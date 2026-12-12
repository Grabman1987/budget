// @vitest-environment jsdom
import { cents } from '@budget/domain';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ActionLink,
  Amount,
  ChartAnnotation,
  PageHeader,
  PeriodStepper,
  SectionCard,
  StatHero,
  StatusChip,
} from './blueprint';

describe('Amount', () => {
  it('shows a negative balance in ink with a true minus, not as a signal', () => {
    render(<Amount cents={cents(-675375)} />);
    const amount = screen.getByText('−6.753,75 €');
    expect(amount.className).toContain('bp-amount-auto');
    expect(amount.className).not.toContain('critical');
  });

  it('signs a deviation and marks its direction', () => {
    const { container } = render(
      <>
        <Amount cents={cents(150)} tone="delta" />
        <Amount cents={cents(-150)} tone="delta" />
        <Amount cents={cents(0)} tone="delta" />
      </>,
    );
    const [plus, minus, zero] = [...container.querySelectorAll('.bp-amount')];
    expect(plus?.textContent).toBe('+1,50 €');
    expect(plus?.className).toContain('bp-amount-plus');
    expect(minus?.textContent).toBe('−1,50 €');
    expect(minus?.className).toContain('bp-amount-minus');
    expect(zero?.textContent).toBe('0,00 €');
    expect(zero?.className).toContain('bp-amount-zero');
  });

  it('turns red only on request and can drop cents', () => {
    render(<Amount cents={cents(-169850)} tone="critical" whole />);
    expect(screen.getByText('−1.699 €').className).toContain('bp-amount-critical');
  });
});

describe('StatusChip', () => {
  it('has four states, each with icon and text', () => {
    const { container } = render(
      <>
        <StatusChip state="ok" />
        <StatusChip state="open" />
        <StatusChip state="due" since="in 2 Tagen" />
        <StatusChip state="critical">ohne Deckung</StatusChip>
      </>,
    );
    const chips = [...container.querySelectorAll('.bp-chip')];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'geprüft',
      'offen',
      'fälligin 2 Tagen',
      'ohne Deckung',
    ]);
    for (const chip of chips) expect(chip.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('SectionCard, ActionLink, StatHero, PageHeader', () => {
  it('names the section by its title and keeps the number out of the name', () => {
    render(
      <SectionCard no={3} title="Fällig" link={<ActionLink href="/plan">Alle</ActionLink>}>
        Inhalt
      </SectionCard>,
    );
    expect(screen.getByRole('region', { name: 'Fällig' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Fällig' })).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Alle' });
    expect(link.getAttribute('href')).toBe('/plan');
    expect(link.textContent).toBe('Alle →');
  });

  it('takes a heading id, a density and the page hooks of a section', () => {
    render(
      <SectionCard
        no={2}
        title="Kontoprognose"
        headingId="forecast-title"
        density="compact"
        className="hv-card"
        data-card="forecast"
        aria-busy
      />,
    );
    const section = screen.getByRole('region', { name: 'Kontoprognose' });
    expect(section.className).toBe('bp-section bp-section-compact hv-card');
    expect(section.getAttribute('data-card')).toBe('forecast');
    expect(section.getAttribute('aria-busy')).toBe('true');
    expect(section.querySelector('h2')?.id).toBe('forecast-title');
    expect(section.querySelector('.bp-section-no')?.textContent).toBe('2');
  });

  it('draws the hero with label, figure, sub-line and warning', () => {
    render(
      <StatHero label="Frei bis Gehalt" sub="Stand 17.09." warning="200 € umschichten">
        <Amount cents={cents(-19101)} tone="critical" />
      </StatHero>,
    );
    expect(screen.getByText('Frei bis Gehalt').className).toBe('bp-hero-label');
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('−191,01 €')).toBeTruthy();
    expect(screen.getByText('200 € umschichten')).toBeTruthy();
  });

  it('puts title, period and actions into the page header', () => {
    let steps = 0;
    render(
      <PageHeader
        title="Plan"
        period={<PeriodStepper label="Dezember 2026" onNext={() => (steps += 1)} />}
        actions={<button type="button">Ziel</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Plan' })).toBeTruthy();
    expect(screen.getByText('Dezember 2026')).toBeTruthy();
    const previous = screen.getByRole('button', { name: 'Vorheriger Zeitraum' });
    expect((previous as HTMLButtonElement).disabled).toBe(true);
    screen.getByRole('button', { name: 'Nächster Zeitraum' }).click();
    expect(steps).toBe(1);
  });
});

describe('ChartAnnotation', () => {
  it('labels a reference line directly, in uppercase, with the figure', () => {
    const { container } = render(
      <svg>
        <ChartAnnotation kind="reference" y={40} x1={0} x2={200} label="Deckel" value="2.380 €" />
        <ChartAnnotation
          kind="dimension"
          orientation="horizontal"
          from={20}
          to={120}
          at={80}
          label="Bis Gehalt"
          alert
        />
        <ChartAnnotation kind="callout" x={150} y={120} label="Tiefstand" value="−191,01 €" />
      </svg>,
    );
    const texts = [...container.querySelectorAll('text')].map((text) => text.textContent);
    expect(texts).toEqual(['DECKEL 2.380 €', 'BIS GEHALT', 'TIEFSTAND −191,01 €']);
    expect(container.querySelectorAll('line.bp-reference')).toHaveLength(3);
    expect(container.querySelector('.bp-annotation-text.is-alert')).not.toBeNull();
  });
});
