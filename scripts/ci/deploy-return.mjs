import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/**
 * Fly has a single machine: when a new version refuses to start, the old one does not come back by
 * itself. `remember` stores the running image before a deploy; `return` deploys it again, but only
 * when the new version stopped at the balance guard (packages/db/src/balance-guard.ts), which has
 * rolled the database back. After any other failure the database may already be migrated, so
 * nothing happens automatically (docs/ops.md, sections 10 and 11).
 */

/** The message with its number, not the bare word: a crash can print the source line of the code. */
const MARKER = /BALANCE_GUARD: \d+ deviation/;

/** Image of the one machine as `registry/repository:tag` (or `@digest`), `''` when unknown. */
export function imageOf(machines) {
  if (machines.length !== 1) return '';
  const ref = machines[0].image_ref;
  if (ref?.registry && ref.repository && (ref.tag || ref.digest))
    return `${ref.registry}/${ref.repository}${ref.tag ? `:${ref.tag}` : `@${ref.digest}`}`;
  return machines[0].config?.image ?? '';
}

/** Log entries of `flyctl logs --json`: one JSON object each, pretty-printed or one per line. */
export function parseLog(text) {
  return text
    .split(/(?<=\})\s*\n(?=\{)/)
    .map((part) => {
      try {
        return JSON.parse(part);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Marker written since the deploy began; an older one belongs to an earlier attempt. */
export const guardStopped = (entries, since) =>
  entries.some(
    (entry) => MARKER.test(entry.message ?? '') && Date.parse(entry.timestamp) >= Date.parse(since),
  );

export function decide({ health, revision, stopped, image }) {
  if (health?.status === 'ok' && health.revision === revision) return 'live';
  if (!stopped) return health?.status === 'ok' ? 'previous-live' : 'other-cause';
  return image ? 'return' : 'no-image';
}

const MESSAGES = {
  live: 'The new revision is live; the job failed for another reason. Nothing was returned.',
  'previous-live': 'The new revision did not start; the previous version is still live.',
  'other-cause':
    'The new revision is not live and the log shows no BALANCE_GUARD. The previous image was NOT started, because the database may already be migrated. See docs/ops.md, section 11.',
  'no-image':
    'BALANCE_GUARD stopped the new revision and the previous image is unknown. Deploy it by hand, see docs/ops.md, section 11.',
};

const fly = (...args) =>
  execFileSync('flyctl', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

async function health() {
  try {
    const response = await fetch(process.env.HEALTH_URL, { signal: AbortSignal.timeout(10_000) });
    return await response.json();
  } catch {
    return null;
  }
}

function remember() {
  const image = imageOf(JSON.parse(fly('machines', 'list', '--json')));
  appendFileSync(process.env.GITHUB_OUTPUT, `image=${image}\nsince=${new Date().toISOString()}\n`);
  console.log(image ? `Running image: ${image}` : '::warning::The running image is unknown.');
}

async function comeBack() {
  const { REVISION: revision, IMAGE: image, SINCE: since } = process.env;
  let stopped = false;
  // The log can arrive a little later than the crash.
  for (let attempt = 0; attempt < 6 && !stopped; attempt++) {
    if (attempt > 0) await sleep(10_000);
    try {
      stopped = guardStopped(parseLog(fly('logs', '--no-tail', '--json')), since);
    } catch {
      console.log('::warning::Reading the machine log failed.');
    }
  }
  const decision = decide({ health: await health(), revision, stopped, image });
  if (decision !== 'return') throw new Error(MESSAGES[decision]);
  console.log(`BALANCE_GUARD stopped ${revision}; deploying ${image} again.`);
  execFileSync('flyctl', ['deploy', '--image', image, '--ha=false'], { stdio: 'inherit' });
  for (let attempt = 0; attempt < 36; attempt++) {
    const now = await health();
    if (now?.status === 'ok' && now.revision !== revision)
      throw new Error(
        `BALANCE_GUARD: a migration would have changed balances, so the release was refused. The database is unchanged and the previous version is live again (${now.revision ?? 'unknown revision'}).`,
      );
    await sleep(5_000);
  }
  throw new Error('BALANCE_GUARD: the previous image was deployed but /health is not ok. Act now.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'remember') remember();
    else await comeBack();
  } catch (error) {
    // `return` always ends red: the requested revision is not what runs, whatever came of it.
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
