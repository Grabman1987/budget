// F21 (issue #1499): the note keeps every character when typed fast or pasted, also on a slow CPU.
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-10-20' });
const TEXT = '07.12., bis 21.12. 19.12.; ab';

test('fast typing keeps every character', async ({ page, isolatedLedger }) => {
  test.setTimeout(100_000);
  const { origin } = isolatedLedger;
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(`/api${path}`, { headers: { origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const { account } = await post('/accounts', {
    name: 'Giro',
    type: 'checking',
    openingDate: '2026-01-01',
    openingBalanceCents: 100000,
  });
  const { account: other } = await post('/accounts', {
    name: 'Sparen',
    type: 'savings',
    openingDate: '2026-01-01',
    openingBalanceCents: 0,
  });
  const cdp = await page.context().newCDPSession(page);
  for (const rate of [1, 4]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.goto(`/konten/${account.id}?panel=buchung`);
    const dialog = page.getByRole('dialog', { name: 'Buchung erfassen', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Umbuchung', exact: true }).click();
    await dialog.getByLabel('Nach Konto', { exact: true }).selectOption(other.id);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const note = dialog.getByLabel('Notiz', { exact: true });
    const check = async (how: string) => {
      await expect(note, `${how}, CPU ${rate}x slower`).toHaveValue(TEXT);
      await note.fill('');
      await note.click();
    };
    await note.click();
    await page.keyboard.type(TEXT);
    await check('typed');
    await Promise.all(
      [...TEXT].flatMap((c) => [
        cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: c, key: c }),
        cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }),
      ]),
    );
    await check('burst');
    await cdp.send('Input.insertText', { text: TEXT });
    await check('paste');
  }
});
