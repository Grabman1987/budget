// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { VariableBasis } from './variable-basis';

vi.mock('../shell/app-link', () => ({
  AppLink: ({ children }: { children: string }) => <a href="/plan/monat">{children}</a>,
}));

const average = {
  month: '2026-10',
  monthlyCents: 30_000,
  varies: false,
  basis: 'average',
} as const;

it('asks for targets only while none apply, and names the month they start (#1456)', () => {
  const { rerender } = render(<VariableBasis variable={average} />);
  expect(screen.getByRole('link', { name: 'Ziele setzen' })).toBeTruthy();
  rerender(
    <VariableBasis
      variable={{
        ...average,
        next: { month: '2027-01', monthlyCents: 50_000, varies: true, basis: 'targets' },
      }}
    />,
  );
  expect(screen.queryByRole('link')).toBeNull();
  const text = screen.getByTestId('liq-variable-basis').textContent!.replace(/\s/g, ' ');
  expect(text).toMatch(
    /Schnitt der letzten 3 Monate; ab J\S+ 2027 im Schnitt .*500.* laut Monatszielen$/,
  );
});
