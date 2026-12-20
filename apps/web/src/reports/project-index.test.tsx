// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { projectIndex } from '@budget/domain';
import { setAmountsHidden } from '@budget/ui';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectIndex } from './project-index';
vi.mock('../shell/app-link', () => ({
  AppLink: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: Record<string, string>;
    children: string;
  }) => <a href={to + '?' + new URLSearchParams(search)}>{children}</a>,
}));
afterEach(() => {
  cleanup();
  setAmountsHidden(false);
});
const deposit = { date: '2026-01-05', bookingId: 'in', amountCents: 100000 };
const comparison = projectIndex(
  [
    {
      flows: [deposit],
      internal: [],
      bookings: [deposit],
      fees: [],
      unassigned: [],
      bookedEarnings: [],
      basisKnown: true,
      valueCents: 90000,
      openCents: 'manual',
    },
  ],
  [{ date: '2026-01-07', bookingId: 'cost', amountCents: -5000, kind: 'cost' }],
  new Map([[deposit.date, 100000000]]),
  110000000,
);
it('opens the signed comparison at its source bookings and respects privacy', () => {
  render(
    <ProjectIndex
      investment={{ name: 'Musterindex', comparison }}
      name="Demo"
      today="2026-01-08"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /250,00/ }));
  const details = screen.getByLabelText(/Unterschied .*250,00/).closest('details')!;
  expect(details.open).toBe(true);
  expect(
    within(details)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href')),
  ).toContain('/konten/buchungen?buchung=cost');
  act(() => setAmountsHidden(true));
  expect(document.body.textContent).not.toContain('250,00');
});
it('explains a quote gap without showing a comparison', () => {
  render(
    <ProjectIndex
      investment={{
        name: 'Musterindex',
        comparison: { ...comparison, difference: null, index: null, gaps: ['quotes'] },
      }}
      name="Demo"
      today="2026-01-08"
    />,
  );
  expect(screen.getByText(/fehlt ein EUR-Kurs/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /250,00/ })).toBeNull();
});
