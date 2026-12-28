import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  applyBookEntries,
  applyContactAllocations,
  applyInstrumentFacts,
  applyOwnerConfig,
  applyOwnerTrades,
  applySourceRebuild,
  applyMoves,
  applyPayslips,
  listAuditGroups,
  migrateDatabase,
  openDatabase,
  orderAccountsByNames,
  parseBookFile,
  parseContactAllocateFile,
  parseGroupsFile,
  parsePayslipsFile,
  parseInstrumentFactsFile,
  parseOwnerConfigFile,
  parseOwnerTradesFile,
  planGroupMoves,
  summarizeOwnerConfig,
  summarizePayslips,
  undoAuditGroups,
  withUnchangedBalances,
  type Executor,
  type MovePlan,
} from '@budget/db';
import { todayInVienna } from '@budget/domain';
import { mappingSchema } from '@budget/import-ynab';
import { backupConfigFromEnv } from '../backup/backup';
import {
  litestreamRestorer,
  recordRestoreTest,
  restoreTestLogLine,
  restoreTestMessage,
  runRestoreTest,
} from '../backup/restore-test';
import { deleteRun, saveMapping } from './staging';
import { applyBankInboxEntries, listBankInbox, parseBankInboxFile } from './operator-bank-inbox';
import { referenceCheck } from './reference-check';
import { findRun, runTask, type ImportTask } from './tasks';
import { applyRestructure, parseRestructureFile } from './operator-restructure';
import { BankSync } from '../bank-sync/service';

/**
 * One-time YNAB migration on the server (owner decision 01.10.2026: no import feature in the app;
 * the owner-authorized migration runs as an operator task). Same tasks as the former wizard:
 * stage → mapping → dry run (Gate 2) → commit, each one transaction; revert undoes a whole run.
 *
 *   node migrate-cli.js stage --register <file> --plan <file> --mapping <file>
 *   node migrate-cli.js dry-run|report|commit|revert|delete --run <id>
 *   node migrate-cli.js order-accounts --names "A|B|C" [--dry-run]
 *   node migrate-cli.js list-groups --since <ISO ts> [--until <ts>] [--entity envelope_month] [--out <file>]
 *   node migrate-cli.js undo-group --group <id> [--group <id> ...] [--dry-run]
 *   node migrate-cli.js move-money --month YYYY-MM --from "<name>" --to "<name>" --cents N [--dry-run]
 *   node migrate-cli.js move-money --file <list-groups json> [--allow-unbalanced] [--dry-run]
 *   node migrate-cli.js book --file <json> [--dry-run] [--details]
 *   node migrate-cli.js payslips --file <json> [--dry-run] [--details] [--replace]
 *   node migrate-cli.js instrument-facts --file <json> [--dry-run]
 *   node migrate-cli.js owner-config --file <json> [--dry-run] [--details] [--max-bookings <n>]
 *   node migrate-cli.js contact-allocate --file <json> [--dry-run] [--details] [--unlock]
 *   node migrate-cli.js restructure --file <json> [--dry-run] [--details]
 *   node migrate-cli.js owner-trades --file <json> [--dry-run] [--details]
 *   node migrate-cli.js bank-inbox list [--source <bankSyncAccountId>] [--out <file>]
 *   node migrate-cli.js bank-inbox apply --file <json> [--dry-run]
 *   node migrate-cli.js bank-posting [--dry-run|--apply] [--source <bankSyncAccountId>] [--max-bookings <n>]
 *   node migrate-cli.js restore-test
 *
 * Output is aggregates only (counts, problem codes, number of differences); `--details` adds the
 * differences themselves for the operator's terminal. Nothing is logged to files.
 *
 * `order-accounts` sets the owner's account order (`sortOrder`) by exact account name, one audit
 * group (the app's "Rückgängig" machinery can undo it by that group id). Names are separated
 * by `|`; unknown or ambiguous names are reported, never created; accounts not listed follow.
 *
 * `list-groups`, `undo-group` and `move-money` are for reverting an import run on which the owner
 * has already budgeted (the revert refuses while assignments of the owner sit on its categories):
 * list the owner's actions, undo them, revert and re-import, then re-apply the moves by category
 * name. All three only call the app's domain functions (`undo`, `moveMoney`, `assignMany`); the
 * writes are audited with the actor `operator`, one audit group per undo and per move.
 *
 * `book` adds, re-dates, re-prices, re-splits or deletes single bookings from a JSON list (private
 * file, never in the repo): `[{id, kind: add|change_amount|change_date|set_splits|delete, ...}]`. Accounts, categories
 * and payees are given by exact name (accounts and categories are never created, a payee is, as in
 * the app); an existing booking is addressed by `match {account, date, amountCents, payee?, memo?}`
 * and must resolve to exactly one. It calls the booking functions behind the HTTP routes, so
 * transfer pairing, splits, trade cash flows, reconciliation locks and envelopes hold as in the
 * app; what the app refuses is skipped. Each entry is one audit group (actor `operator`) that the
 * app's Rückgängig or `undo-group` reverts on its own. Skipped entries are reported with a reason
 * and the exit code is 3. Running a list twice adds twice: there is no de-duplication.
 * A transfer `add` may carry `transferCategory`; a `match` may be narrowed with `category` and
 * `transferAccount`. `unlock: true` on a change or delete entry unlocks that one reconciled booking (as the app's
 * `unlockReconciled`); without it a reconciled booking is skipped.
 *
 * `payslips` imports historical payslips from a private JSON file `{payslips: [...]}` whose entries
 * mirror the input of the app's payslip route (`month, kind, specialType, grossCents, svCents,
 * taxCents, netCents, lines`) plus `salaryBooking {account, date, amountCents, payee?}`, which is
 * resolved to exactly one booking (date within 3 days) for the link, else the payslip is imported
 * unlinked. One audit group per payslip (actor `operator`, `undo-group`). An existing payslip for
 * the same month, kind and special type is reported as `exists` and kept unless `--replace`.
 * `instrument-facts` enters private per-instrument values from a JSON file (never in the repo):
 * `{securities: [{isin, terBp?, leverageFactorTenths?}], employerPension: [{month, amountCents}],
 * bookSettings?: {birthYear?, birthMonth?}}`.
 * A security is matched by ISIN (exactly one live one, else skipped with a reason), only non-null
 * fields are written, equal values are reported as unchanged. Pension months are upserted through
 * the rules settings function. Every entry is one audit group (actor `operator`) that Rückgängig
 * or `undo-group` reverts on its own; `--dry-run` reports exactly what would change. Exit code 3
 * if an entry was skipped.
 * `bank-inbox list` prints the open bank candidates (and unchecked bank bookings) of the inbox as
 * JSON with the app's match suggestions; it is read-only and writes nothing but `--out`. `bank-inbox
 * apply` runs decisions from a private JSON list `[{id, candidate|bankBooking, action, ...}]`
 * (`merge`, `transfer`, `confirm`, `dismiss`, `resolve-info`; schema: docs/ops.md) through the
 * functions behind the app's inbox actions. One audit group per entry (actor `operator`,
 * `undo-group`); what the app refuses is skipped with a reason and the exit code is 3.
 * `owner-config` loads the owner's private settings from one JSON file (never in the repo), all
 * sections optional: `createCategories`, `createSecurities`, `cryptoMappings`, `splitCategories`,
 * `profile`, `rules`, `categoryStages`, `assetClasses`,
 * `securities`, `expectedPayments`, `skipOccurrences`, `clearBookings` (schema: docs/ops.md).
 * Every entry calls the function behind the matching app route, shares one audit group per run
 * (actor `operator`, `undo-group` reverts the run) and reports `created`, `updated`, `unchanged`
 * or `skipped <reason>`; a second run reports everything as unchanged. Exit code 3 if an entry
 * was skipped; `--dry-run` rolls everything back and reports what would change.
 *
 * `order-accounts`, `move-money`, `payslips`, `instrument-facts` and `owner-config` without
 * `clearBookings` must never move an account balance: they run under `withUnchangedBalances`,
 * which rolls the whole run back and exits with 1 on a deviation. `restructure` has its own,
 * stricter comparison; the remaining commands change balances on purpose.
 */

const args = process.argv.slice(2);
const command = args[0];
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const optionsAll = (name: string) =>
  args.flatMap((a, i) => (a === `--${name}` && args[i + 1] !== undefined ? [args[i + 1]!] : []));
const required = (name: string) => {
  const value = option(name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
};

const dataDir = resolve(process.env['DATA_DIR'] ?? 'data');
const databasePath = resolve(process.env['DATABASE_PATH'] ?? resolve(dataDir, 'budget.sqlite'));
if (command === 'reference-check') process.exit(referenceCheck(databasePath, args.slice(1)));
if (command === 'bank-posting' && !existsSync(databasePath))
  throw new Error('bank-posting requires an existing database');
const { db, close } = openDatabase(databasePath);
// The server migrates at start; a fresh local database (a test run) needs it here too.
if (command !== 'bank-posting' && process.env['BUDGET_MIGRATIONS_DIR'])
  migrateDatabase(db, process.env['BUDGET_MIGRATIONS_DIR']);
const ctx = { today: todayInVienna() };

function run(task: ImportTask) {
  const { status, body } = runTask(db, task, ctx);
  return { status, body: body as Record<string, unknown> };
}

interface Problem {
  severity: string;
  code: string;
}
function printEvaluation(body: Record<string, unknown>) {
  const problems = (body['problems'] as Problem[] | undefined) ?? [];
  const byCode = new Map<string, number>();
  for (const p of problems)
    byCode.set(`${p.severity} ${p.code}`, (byCode.get(`${p.severity} ${p.code}`) ?? 0) + 1);
  const rec = body['reconciliation'] as {
    differences: unknown[];
    checked: unknown;
    moved: unknown[];
  };
  const ledger = (body['ledger'] as unknown[] | undefined) ?? [];
  console.log('start month   ', body['startMonth']);
  console.log('mapping ver.  ', body['mappingVersion']);
  console.log('accounts      ', (body['accounts'] as unknown[]).length);
  console.log('problems      ', problems.length, Object.fromEntries(byCode));
  console.log('checked       ', JSON.stringify(rec.checked));
  console.log('differences   ', rec.differences.length, '(Gate 2: export vs. target model)');
  console.log('moved by rules', rec.moved.length);
  console.log('app vs import ', ledger.length, '(written ledger vs. target model)');
  if (body['change']) console.log('change        ', JSON.stringify(body['change']));
  if (args.includes('--details')) {
    console.log(JSON.stringify({ differences: rec.differences, ledger }, null, 1));
  }
}

try {
  switch (command) {
    case 'stage': {
      const register = required('register');
      const plan = required('plan');
      const mapping = mappingSchema.parse(JSON.parse(readFileSync(required('mapping'), 'utf8')));
      const { status, body } = run({
        kind: 'stage',
        register: { name: basename(register), bytes: readFileSync(register) },
        plan: { name: basename(plan), bytes: readFileSync(plan) },
      });
      if (status !== 201 && status !== 200)
        throw new Error(`stage failed: ${JSON.stringify(body)}`);
      const runView = body['run'] as { id: string; summary: unknown } | undefined;
      if (!runView) throw new Error(`stage failed: ${JSON.stringify(body)}`);
      const version = saveMapping(db, runView.id, mapping);
      console.log('run           ', runView.id);
      console.log('summary       ', JSON.stringify(runView.summary));
      console.log('same export as', JSON.stringify(body['sameExportAs']));
      console.log('mapping ver.  ', version);
      break;
    }
    case 'dry-run':
    case 'report':
      printEvaluation(run({ kind: command, runId: required('run') }).body);
      break;
    case 'commit': {
      const { body } = run({ kind: 'commit', runId: required('run'), deleteMissing: false });
      printEvaluation(body);
      console.log('run status    ', (body['run'] as { status: string }).status);
      break;
    }
    case 'revert': {
      const { body } = run({ kind: 'revert', runId: required('run'), force: false });
      console.log('run status    ', (body['run'] as { status: string }).status);
      break;
    }
    case 'delete': {
      console.log('deleted       ', deleteRun(db, findRun(db, required('run'))));
      break;
    }
    case 'order-accounts': {
      const names = required('names').split('|');
      const result = withUnchangedBalances(db, (tx) =>
        orderAccountsByNames(
          tx,
          names,
          { actor: 'operator' },
          {
            dryRun: args.includes('--dry-run'),
          },
        ),
      );
      const listed = names.filter((n) => n.trim()).length - result.unknown.length;
      console.log('listed names  ', names.filter((n) => n.trim()).length);
      console.log('matched       ', listed - result.ambiguous.length);
      console.log('unknown       ', result.unknown.length, JSON.stringify(result.unknown));
      console.log('ambiguous     ', result.ambiguous.length, JSON.stringify(result.ambiguous));
      console.log('accounts total', result.order.length);
      console.log('rows changed  ', result.changed, args.includes('--dry-run') ? '(dry run)' : '');
      if (result.groupId) console.log('audit group   ', result.groupId);
      break;
    }
    case 'list-groups': {
      const entity = option('entity');
      const until = option('until');
      const groups = listAuditGroups(db, {
        since: required('since'),
        ...(until && { until }),
        ...(entity && { entity }),
      });
      for (const g of groups) {
        console.log(g.groupId, g.ts, g.actor);
        for (const line of g.summary) console.log('   ', line);
      }
      console.log('groups        ', groups.length);
      const out = option('out');
      if (out) {
        const moves = groups
          .filter((g) => g.moves.length > 0)
          .map(({ groupId, ts, moves }) => ({ groupId, ts, moves }));
        writeFileSync(out, `${JSON.stringify(moves, null, 2)}${String.fromCharCode(10)}`);
        console.log('written       ', moves.length, 'groups with moves to', out);
      }
      break;
    }
    case 'undo-group': {
      const dryRun = args.includes('--dry-run');
      const done = undoAuditGroups(db, optionsAll('group'), { actor: 'operator' }, { dryRun });
      for (const d of done)
        console.log('undone        ', d.groupId, d.entries, 'entries', d.undoGroupId);
      console.log('groups        ', done.length, dryRun ? '(dry run)' : '');
      break;
    }
    case 'move-money': {
      const dryRun = args.includes('--dry-run');
      const file = option('file');
      let plan: MovePlan;
      if (file) {
        if (['month', 'from', 'to', 'cents'].some((n) => option(n) !== undefined))
          throw new Error('--file cannot be combined with --month, --from, --to or --cents');
        plan = planGroupMoves(parseGroupsFile(JSON.parse(readFileSync(file, 'utf8'))), {
          allowUnbalanced: args.includes('--allow-unbalanced'),
        });
      } else {
        const text = required('cents');
        if (!/^\d+$/.test(text)) throw new Error('--cents must be a positive whole number');
        plan = {
          moves: [
            {
              month: required('month'),
              from: required('from').trim(),
              to: required('to').trim(),
              cents: Number(text),
            },
          ],
          assignments: [],
          skipped: [],
        };
      }
      for (const s of plan.skipped)
        console.log(
          'skipped       ',
          s.groupId ?? '-',
          s.month,
          s.reason,
          `net ${s.netCents}`,
          JSON.stringify(s.lines),
        );
      const done = withUnchangedBalances(db, (tx) =>
        applyMoves(tx, plan, { actor: 'operator' }, { dryRun }),
      );
      for (const d of done)
        console.log(
          d.kind === 'move' ? 'moved         ' : 'assigned      ',
          d.month,
          d.kind === 'move' ? `${d.from} -> ${d.to}` : d.category,
          d.cents,
          d.groupId,
        );
      console.log(
        'moves         ',
        done.length,
        'skipped',
        plan.skipped.length,
        dryRun ? '(dry run)' : '',
      );
      if (plan.skipped.length > 0) process.exitCode = 3;
      break;
    }
    case 'book': {
      const dryRun = args.includes('--dry-run');
      const entries = parseBookFile(JSON.parse(readFileSync(required('file'), 'utf8')));
      const outcomes = applyBookEntries(db, entries, { actor: 'operator' }, { dryRun });
      let skipped = 0;
      for (const o of outcomes) {
        if (o.status === 'skipped') {
          skipped += 1;
          console.log('skipped       ', o.id, o.reason, o.candidates);
          if (args.includes('--details')) console.log('              ', o.detail);
          continue;
        }
        console.log(o.kind, o.id, o.account, o.date, o.cents, o.groupId || '(dry run)');
      }
      console.log(
        'entries       ',
        outcomes.length,
        'done',
        outcomes.length - skipped,
        'skipped',
        skipped,
        dryRun ? '(dry run)' : '',
      );
      if (skipped > 0) process.exitCode = 3;
      break;
    }
    case 'payslips': {
      const dryRun = args.includes('--dry-run');
      const replace = args.includes('--replace');
      const entries = parsePayslipsFile(JSON.parse(readFileSync(required('file'), 'utf8')));
      const outcomes = withUnchangedBalances(db, (tx) =>
        applyPayslips(tx, entries, { actor: 'operator' }, { dryRun, replace }),
      );
      const details = args.includes('--details');
      for (const o of outcomes) {
        const slip = `${o.month} ${o.kind}${o.specialType ? `/${o.specialType}` : ''}`;
        if (o.status === 'skipped') {
          console.log('skipped       ', slip, o.reason);
          if (details) console.log('              ', o.detail);
          continue;
        }
        if (o.status === 'exists') {
          console.log('exists        ', slip);
          continue;
        }
        const link = o.linked ? 'linked' : `unlinked ${o.unlinkedReason ?? ''}`.trim();
        console.log(o.status.padEnd(14), slip, link, o.groupId || '(dry run)');
        if (details && !o.linked)
          console.log(
            '              ',
            `net ${o.netCents}`,
            `candidates ${o.candidates ?? 0}`,
            o.detail ?? '',
          );
      }
      const sum = summarizePayslips(outcomes);
      console.log(
        'payslips',
        sum.payslips,
        'created',
        sum.created,
        ...(replace ? ['replaced', sum.replaced] : []),
        'exists',
        sum.exists,
        'unlinked',
        sum.unlinked,
        'skipped',
        sum.skipped,
        dryRun ? '(dry run)' : '',
      );
      if (sum.skipped > 0) process.exitCode = 3;
      break;
    }
    case 'instrument-facts': {
      const dryRun = args.includes('--dry-run');
      const facts = parseInstrumentFactsFile(
        JSON.parse(readFileSync(required('file'), 'utf8')),
        ctx.today,
      );
      const result = withUnchangedBalances(db, (tx) =>
        applyInstrumentFacts(tx, facts, { actor: 'operator' }, { dryRun, today: ctx.today }),
      );
      const count = (status: string) => result.securities.filter((o) => o.status === status).length;
      for (const o of result.securities) {
        if (o.status === 'skipped') {
          console.log('skipped       ', o.isin, o.reason, o.candidates);
          if (args.includes('--details')) console.log('              ', o.detail);
        } else
          console.log(
            o.status === 'updated' ? 'updated       ' : 'unchanged     ',
            o.isin,
            o.changes.join(', '),
            o.groupId || (o.status === 'updated' ? '(dry run)' : ''),
          );
      }
      for (const o of result.pension)
        console.log(
          o.status === 'upserted' ? 'pension       ' : `pension ${o.status}`.padEnd(14),
          o.month,
          o.amountCents,
          o.detail,
          o.groupId || (o.status === 'upserted' ? '(dry run)' : ''),
        );
      if (result.settings) {
        const o = result.settings;
        console.log(
          o.status === 'updated' ? 'settings       ' : `settings ${o.status}`.padEnd(14),
          o.birthMonth,
          o.detail,
          o.groupId || (o.status === 'updated' ? '(dry run)' : ''),
        );
      }
      const secSkipped = count('skipped');
      const pensionSkipped = result.pension.filter((o) => o.status === 'skipped').length;
      console.log(
        'securities    ',
        result.securities.length,
        'updated',
        count('updated'),
        'unchanged',
        count('unchanged'),
        'skipped',
        secSkipped,
        dryRun ? '(dry run)' : '',
      );
      console.log(
        'pension       ',
        result.pension.filter((o) => o.status === 'upserted').length,
        'upserted',
        result.pension.filter((o) => o.status === 'unchanged').length,
        'unchanged',
        pensionSkipped,
        'skipped',
        dryRun ? '(dry run)' : '',
      );
      if (result.settings)
        console.log('settings      ', result.settings.status, dryRun ? '(dry run)' : '');
      if (secSkipped + pensionSkipped + (result.settings?.status === 'skipped' ? 1 : 0) > 0)
        process.exitCode = 3;
      break;
    }
    case 'source-rebuild': {
      if (args.at(-1) === '--staked-now') throw new Error('--staked-now requires ASSET-NAME=units');
      if (args.at(-1) === '--trace' || optionsAll('trace').some((name) => name.startsWith('--')))
        throw new Error('--trace requires a mapped security name');
      const reportPath = option('report') ? resolve(required('report')) : null;
      if (reportPath) {
        const rel = relative(
          realpathSync(dataDir),
          resolve(realpathSync(dirname(reportPath)), basename(reportPath)),
        );
        if (!rel || rel.startsWith('..') || isAbsolute(rel))
          throw new Error('--report must be a new file inside DATA_DIR on the private volume');
      }
      const result = db.transaction((tx) => {
        const result = applySourceRebuild(
          tx,
          {
            depot: required('depot'),
            cash: required('cash'),
            since: required('since'),
            today: ctx.today,
            dryRun: args.includes('--dry-run'),
            unlock: args.includes('--unlock'),
            residualToOpening: args.includes('--residual-to-opening'),
            stakedNow: optionsAll('staked-now'),
            trace: optionsAll('trace'),
          },
          { actor: 'operator' },
        );
        // A report write failure rolls the ledger back too; never overwrite a private report.
        if (reportPath)
          writeFileSync(reportPath, JSON.stringify(result, null, 2) + '\n', {
            mode: 0o600,
            flag: 'wx',
          });
        return result;
      });
      console.log('summary', JSON.stringify(result.counts), result.dryRun ? '(dry run)' : '');
      console.log('group', result.groupId || '(no changes)');
      console.log('created by kind', JSON.stringify(result.createdByKind));
      console.log('opening cash', JSON.stringify(result.openingCash));
      console.log('cash end', JSON.stringify(result.cashEnd));
      console.log('cash top 20', JSON.stringify(result.cashTop20));
      console.log('unit differences', JSON.stringify(result.units.filter((u) => u.differenceE8)));
      console.log('residual to opening', JSON.stringify(result.residualToOpening));
      console.log('residual to opening', JSON.stringify(result.residualToOpening));
      console.log('staked', JSON.stringify(result.staked));
      console.log('fx_converted', JSON.stringify(result.fx_converted));
      console.log(
        'fx_nearest',
        JSON.stringify(result.issues.filter((i) => i.reason === 'fx_nearest')),
      );
      console.log('dust', JSON.stringify(result.dust));
      console.log(
        'fx_fallback_price',
        JSON.stringify(result.issues.filter((i) => i.reason === 'fx_fallback_price')),
      );
      console.log(
        'split_from_balance',
        JSON.stringify(result.issues.filter((i) => i.reason === 'split_from_balance')),
      );
      console.log('unhandled operations', JSON.stringify(result.unhandledOperations));
      for (const month of result.trace) console.log('trace', JSON.stringify(month));
      if (args.includes('--details')) console.log(JSON.stringify(result, null, 2));
      if (
        (result.counts['skipped'] ?? 0) +
        (result.counts['issues'] ?? 0) +
        (result.counts['unitDifferences'] ?? 0) +
        (result.counts['unmatchedFiat'] ?? 0)
      )
        process.exitCode = 3;
      break;
    }
    case 'owner-trades': {
      const dryRun = args.includes('--dry-run');
      const file = parseOwnerTradesFile(JSON.parse(readFileSync(required('file'), 'utf8')));
      const result = applyOwnerTrades(db, file, { actor: 'operator' }, { dryRun });
      for (const o of result.outcomes) {
        console.log(
          o.status,
          o.id,
          ...(o.status === 'skipped' ? [o.reason] : []),
          o.account,
          o.date,
          o.tradeKind,
          o.units ?? '*',
          o.amountCents ?? '*',
          o.groupId ||
            (dryRun && o.status !== 'skipped' && o.status !== 'unchanged' ? '(dry run)' : ''),
        );
        if (args.includes('--details') && o.detail) console.log('              ', o.detail);
      }
      console.log('summary', JSON.stringify(result.counts), dryRun ? '(dry run)' : '');
      for (const c of result.cashChanges) console.log('cash-change', c.account, c.cents);
      for (const u of result.unitChanges) console.log('units-change', u.security, u.units);
      if (result.counts.skipped) process.exitCode = 3;
      break;
    }
    case 'restructure': {
      const dryRun = args.includes('--dry-run');
      const config = parseRestructureFile(JSON.parse(readFileSync(required('file'), 'utf8')));
      const outcomes = applyRestructure(db, config, { actor: 'operator' }, { dryRun });
      for (const o of outcomes) {
        console.log(o.section, o.status, o.reason, o.groupId || (dryRun ? '(dry run)' : ''));
        if (args.includes('--details')) console.log('              ', o.key, o.detail);
      }
      console.log(
        'entries',
        outcomes.length,
        'skipped',
        outcomes.filter((o) => o.status === 'skipped').length,
      );
      if (outcomes.some((o) => o.status === 'skipped')) process.exitCode = 3;
      break;
    }
    case 'contact-allocate': {
      const dryRun = args.includes('--dry-run');
      const contents = readFileSync(required('file'), 'utf8');
      let json: unknown;
      try {
        json = JSON.parse(contents);
      } catch {
        throw new Error('Invalid JSON in contact-allocate file');
      }
      const file = parseContactAllocateFile(json);
      const outcomes = applyContactAllocations(
        db,
        file,
        { actor: 'operator' },
        { dryRun, today: ctx.today, unlock: args.includes('--unlock') },
      );
      for (const outcome of outcomes) {
        console.log(
          outcome.status.padEnd(14),
          outcome.index,
          outcome.action,
          outcome.reason,
          outcome.groupId || (dryRun ? '(dry run)' : ''),
        );
        if (args.includes('--details')) console.log('              ', outcome.detail);
      }
      console.log(
        'entries',
        outcomes.length,
        'updated',
        outcomes.filter((o) => o.status === 'updated').length,
        'unchanged',
        outcomes.filter((o) => o.status === 'unchanged').length,
        'skipped',
        outcomes.filter((o) => o.status === 'skipped').length,
      );
      if (outcomes.some((o) => o.status === 'skipped')) process.exitCode = 3;
      break;
    }
    case 'owner-config': {
      const dryRun = args.includes('--dry-run');
      const maxBookings = args.includes('--max-bookings') ? Number(required('max-bookings')) : 25;
      if (!Number.isSafeInteger(maxBookings) || maxBookings < 1)
        throw new Error('--max-bookings must be a positive safe integer');
      const config = parseOwnerConfigFile(
        JSON.parse(readFileSync(required('file'), 'utf8')),
        ctx.today,
      );
      const apply = (tx: Executor) =>
        applyOwnerConfig(
          tx,
          config,
          { actor: 'operator' },
          { dryRun, today: ctx.today, maxBookings },
        );
      // `clearBookings` confirms pending bookings, the only section that moves a booked balance.
      const outcomes = config.clearBookings ? apply(db) : withUnchangedBalances(db, apply);
      const projects = outcomes.filter((o) => o.section === 'projects');
      if (projects.length) {
        const count = (action: 'project' | 'booking', status: string) =>
          projects.filter((o) => o.projectAction === action && o.status === status).length;
        console.log(
          'projects',
          'created',
          count('project', 'created'),
          'unchanged',
          count('project', 'unchanged'),
          'attributed',
          count('booking', 'updated'),
          'bookings_unchanged',
          count('booking', 'unchanged'),
          dryRun ? '(dry run)' : '',
        );
        console.log('projects remaining', count('booking', 'remaining'));
        for (const reason of new Set(
          projects.filter((o) => o.status === 'skipped').map((o) => o.reason),
        ))
          console.log(
            'projects skipped',
            reason,
            projects.filter((o) => o.reason === reason).length,
          );
        const groupId = projects.find((o) => o.groupId)?.groupId;
        if (groupId) console.log('projects group', groupId);
        if (args.includes('--details'))
          for (const o of projects.filter((o) => o.status === 'skipped'))
            console.log(
              'projects skipped',
              o.reason,
              o.bookingDate ?? '',
              o.bookingAmountCents ?? '',
              o.detail,
            );
      }
      for (const o of outcomes.filter((o) => o.section !== 'projects')) {
        if (o.status === 'skipped') {
          console.log('skipped       ', o.section, o.key, o.reason);
          if (args.includes('--details')) console.log('              ', o.detail);
        } else
          console.log(
            o.status.padEnd(14),
            o.section,
            o.key,
            o.detail,
            o.groupId || (o.status === 'unchanged' ? '' : '(dry run)'),
          );
      }
      for (const s of summarizeOwnerConfig(outcomes.filter((o) => o.section !== 'projects')))
        console.log(
          s.section.padEnd(16),
          'created',
          s.created,
          'updated',
          s.updated,
          'unchanged',
          s.unchanged,
          'skipped',
          s.skipped,
          dryRun ? '(dry run)' : '',
        );
      if (outcomes.some((o) => o.status === 'skipped')) process.exitCode = 3;
      break;
    }
    case 'bank-posting': {
      if (args.includes('--dry-run') && args.includes('--apply'))
        throw new Error('--dry-run and --apply exclude each other');
      const sourceId = args.includes('--source') ? required('source').trim() : undefined;
      if (sourceId !== undefined && (!sourceId || sourceId.startsWith('--')))
        throw new Error('--source requires a bankSyncAccountId');
      const maxBookings = args.includes('--max-bookings') ? Number(required('max-bookings')) : 25;
      // Recovery is ledger-only: no provider credentials, network or connection policy change.
      const sync = new BankSync(db, null as never, null as never, '');
      const result = sync.postExistingBooked({
        apply: args.includes('--apply'),
        maxBookings,
        ...(sourceId && { sourceId }),
      });
      console.log(
        'bank-posting',
        JSON.stringify(result),
        args.includes('--apply') ? '' : '(dry run)',
      );
      break;
    }
    case 'bank-inbox': {
      const mode = args[1];
      if (mode === 'list') {
        const sourceId = option('source');
        const result = listBankInbox(db, { ...(sourceId && { sourceId }) });
        const json = `${JSON.stringify([...result.candidates, ...result.bankBookings], null, 2)}${String.fromCharCode(10)}`;
        const out = option('out');
        if (out) writeFileSync(out, json, { mode: 0o600 });
        else process.stdout.write(json);
        console.error(
          'candidates',
          result.candidates.length,
          'bank bookings',
          result.bankBookings.length,
          out ? `written to ${out}` : '',
        );
      } else if (mode === 'apply') {
        const dryRun = args.includes('--dry-run');
        const entries = parseBankInboxFile(JSON.parse(readFileSync(required('file'), 'utf8')));
        const outcomes = applyBankInboxEntries(db, entries, { actor: 'operator' }, { dryRun });
        let skipped = 0;
        for (const o of outcomes) {
          if (o.status === 'skipped') {
            skipped += 1;
            console.log('skipped       ', o.id, o.action, o.reason, o.detail);
            continue;
          }
          console.log(
            'done          ',
            o.id,
            o.action,
            o.target,
            o.bookingId ?? '-',
            o.counterpartId ?? '-',
            o.groupId || '(dry run)',
          );
        }
        console.log(
          'entries       ',
          outcomes.length,
          'done',
          outcomes.length - skipped,
          'skipped',
          skipped,
          dryRun ? '(dry run)' : '',
        );
        if (skipped > 0) process.exitCode = 3;
      } else throw new Error('usage: bank-inbox list|apply (see docs/ops.md)');
      break;
    }
    case 'restore-test': {
      // The monthly restore test on demand (docs/ops.md section 8.4). Reads the live database,
      // restores the replica into a temp folder that is removed again, stores the result like the
      // nightly run. Exit code 1 = failed, 3 = skipped (no space, database changed meanwhile).
      const config = backupConfigFromEnv();
      if (!config) throw new Error('restore-test needs the backup environment (docs/ops.md)');
      const outcome = await runRestoreTest({
        db,
        databasePath,
        config,
        restorer: litestreamRestorer({ databasePath }),
      });
      recordRestoreTest(db, outcome, new Date());
      console.log(restoreTestLogLine(outcome));
      const message = restoreTestMessage(outcome);
      if (message) console.log(message);
      if (outcome.status !== 'ok') process.exitCode = outcome.status === 'failed' ? 1 : 3;
      break;
    }
    default:
      console.log(
        'usage: migrate-cli.js stage|dry-run|report|commit|revert|delete|order-accounts|list-groups|undo-group|move-money|book|payslips|instrument-facts|owner-config|contact-allocate|restructure|owner-trades|source-rebuild|bank-posting|bank-inbox|restore-test|reference-check [options]',
      );
      process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
} finally {
  close();
}
