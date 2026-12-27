// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AccountLimitLine } from './account-limit-line';

afterEach(cleanup);
const line = (kind: 'breach' | 'overdraft', limitCents: number) =>
  render(
    <AccountLimitLine
      name="Konto Muster"
      note={{ kind, day: '2026-03-13', cents: -60_000, limitCents }}
    />,
  ).container.querySelector('p')!;

it('warns about the breach and stays calm inside the credit line (#1499)', () => {
  expect(line('breach', 50_000).textContent).toContain(
    'rutscht am 13.03. auf −600,00 € · Limit −500,00 €',
  );
  cleanup();
  expect(line('breach', 0).textContent).not.toContain('Limit');
  cleanup();
  const calm = line('overdraft', 100_000);
  expect(calm.className).not.toContain('is-breach');
  expect(calm.textContent).toContain(
    'tiefster Stand −600,00 € am 13.03. · im Dispo bis −1.000,00 €',
  );
});
