import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decide, guardStopped, imageOf, parseLog } from './deploy-return.mjs';

const revision = 'a'.repeat(40);
const since = '2026-01-02T10:00:00.000Z';
const image = 'registry.example/app:deployment-1';
const stop =
  'BalanceGuardError: BALANCE_GUARD: 2 deviation(s), everything rolled back; accounts: x';
const entry = (message, timestamp = '2026-01-02T10:01:00.123456789Z') => ({ message, timestamp });

it('remembers the image of exactly one machine', () => {
  const image_ref = { registry: 'registry.example', repository: 'app', tag: 'deployment-1' };
  expect(imageOf([{ image_ref }])).toBe(image);
  expect(imageOf([{ image_ref: { ...image_ref, tag: '', digest: 'sha256:1' } }])).toBe(
    'registry.example/app@sha256:1',
  );
  expect(imageOf([{ config: { image } }])).toBe(image);
  expect(imageOf([])).toBe('');
  expect(imageOf([{ image_ref }, { image_ref }])).toBe('');
});
it('reads log entries, one per line or pretty-printed, and skips anything else', () => {
  const entries = [entry(stop), entry('listening {"a":1}')];
  expect(parseLog(entries.map((e) => JSON.stringify(e)).join('\n'))).toEqual(entries);
  expect(parseLog(entries.map((e) => JSON.stringify(e, null, 2)).join('\n') + '\n')).toEqual(
    entries,
  );
  expect(parseLog('not json')).toEqual([]);
});
it('recognises only the guard message since this deploy began', () => {
  expect(guardStopped([entry('start'), entry(stop)], since)).toBe(true);
  expect(guardStopped([entry(stop, '2026-01-02T09:59:59Z')], since)).toBe(false);
  expect(guardStopped([entry('`BALANCE_GUARD: ${deviations} deviation(s)')], since)).toBe(false);
  expect(guardStopped([entry('Error: SQLITE_FULL')], since)).toBe(false);
  expect(guardStopped([], since)).toBe(false);
});
it.each([
  ['guard stop', { health: null, stopped: true, image }, 'return'],
  [
    'old revision answers',
    { health: { status: 'ok', revision: 'b' }, stopped: true, image },
    'return',
  ],
  [
    'failed build',
    { health: { status: 'ok', revision: 'b' }, stopped: false, image },
    'previous-live',
  ],
  ['another cause', { health: null, stopped: false, image }, 'other-cause'],
  ['unknown image', { health: null, stopped: true, image: '' }, 'no-image'],
  ['new revision live', { health: { status: 'ok', revision }, stopped: true, image }, 'live'],
])('decides: %s', (_name, input, expected) => {
  expect(decide({ revision, ...input })).toBe(expected);
});
it('matches the message the server really throws', () => {
  const source = readFileSync('packages/db/src/balance-guard.ts', 'utf8');
  expect(source).toContain('`BALANCE_GUARD: ${deviations} deviation(s)');
});
it('the workflow remembers before the deploy and returns only after a started deploy failed', () => {
  const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const at = (text) => {
    expect(workflow).toContain(text);
    return workflow.indexOf(text);
  };
  expect(at('deploy-return.mjs remember')).toBeLessThan(at('flyctl deploy --build-arg'));
  expect(at('- name: Verify exact live revision')).toBeLessThan(at('deploy-return.mjs return'));
  expect(workflow).toContain("if: failure() && steps.deploy.outcome != 'skipped'");
});
