import type { Page } from '@playwright/test';

export const longCategory = '🏡 Wohnen und Instandhaltung [jährliche Rücklage]';
export const longSecurity = 'Musterfonds Internationale Infrastruktur und Mobilität [A]';
export const longAccount = 'Verrechnungskonto für laufende Haushaltsausgaben';

// Stress the presentation in this browser context only. Leave the shared ledger untouched.
export async function astraFixture(page: Page, treeWidth: number) {
  await page.addInitScript(
    (width) => localStorage.setItem('budget-sidebar-width', String(width)),
    treeWidth,
  );
  await page.route('**/api/accounts', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    for (const account of json.accounts) {
      if (!['acc-giro', 'acc-tagesgeld'].includes(account.id)) continue;
      const balance = account.id === 'acc-giro' ? -1234567 : -23456;
      account.balanceCents = account.valueEurCents = account.cashValuation.eurCents = balance;
    }
    await route.fulfill({ response, json });
  });
  await page.route('**/api/budget/2026-09*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.categories.find((c: { id: string }) => c.id === 'cat-miete').name = longCategory;
    Object.assign(
      json.summary.envelopes.find((e: { categoryId: string }) => e.categoryId === 'cat-miete'),
      {
        assignedCents: 1234567,
        activityCents: -2469134,
        availableCents: -1234567,
        overspentCents: 1234567,
      },
    );
    await route.fulfill({ response, json });
  });
  await page.route('**/api/portfolio/positions*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.positions[0].name = longSecurity;
    await route.fulfill({ response, json });
  });
  await page.route(/\/api\/expected\/(register-next|occurrences)(\?|$)/, (route) =>
    route.fulfill({
      json: {
        occurrences: [
          {
            occurrenceId: 'sample-due',
            paymentId: 'ep-miete',
            name: 'Musterzahlung',
            kind: 'outflow',
            status: 'expected',
            amountCents: -1234567,
            currency: 'EUR',
            dueDate: '2026-09-18',
            accountId: 'acc-giro',
            accountName: longAccount,
            categoryId: 'cat-miete',
            categoryName: longCategory,
            categoryClass: 'need',
            contactShareCents: 0,
            payeeId: null,
            payeeName: null,
            contactId: null,
            contactName: null,
            incomeTypeId: null,
            incomeTypeName: null,
            bookingId: null,
            bookedAmountCents: null,
            suggestion: null,
            proposalId: null,
            bookedUnlinked: false,
          },
        ],
      },
    }),
  );
}
