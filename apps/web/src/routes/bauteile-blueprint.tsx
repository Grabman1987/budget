import {
  ActionLink,
  Amount,
  Button,
  ChartAnnotation,
  ChartSvg,
  PageHeader,
  PeriodStepper,
  SectionCard,
  StatHero,
  StatusChip,
} from '@budget/ui';
import { cents } from '@budget/domain';
import { useState } from 'react';
import { AppLink } from '../shell/app-link';
import { chartPoints } from '../charts/tooltip-data';
import { useElementWidth } from '../charts/use-element-width';

const MONTHS = ['Oktober 2026', 'November 2026', 'Dezember 2026'];

/** Synthetic sample values only; nothing here comes from a ledger. */
function Annotations({ width }: { width: number }) {
  const height = 180;
  return (
    <ChartSvg
      width={width}
      height={height}
      label="Beispiel für Diagramm-Beschriftungen"
      points={chartPoints(
        ['2026-10-01', '2026-11-01', '2026-12-01'],
        (i) => 16 + (i * (width - 32)) / 2,
        [
          { name: 'Deckel', values: [2380, 2380, 2380], color: 'var(--line)', format: String },
          { name: 'Untergrenze', values: [0, 0, 0], color: 'var(--ink-3)', format: String },
        ],
      )}
    >
      <ChartAnnotation
        kind="reference"
        y={40}
        x1={16}
        x2={width - 16}
        label="Deckel"
        value="2.380 €"
      />
      <ChartAnnotation
        kind="reference"
        y={150}
        x1={16}
        x2={width - 16}
        align="start"
        label="Untergrenze"
        value="0 €"
        alert
      />
      <ChartAnnotation
        kind="dimension"
        orientation="horizontal"
        from={16}
        to={width * 0.38}
        at={84}
        label="Bis Gehalt"
        value="13 Tage"
      />
      <ChartAnnotation
        kind="callout"
        x={width * 0.82}
        y={140}
        shelf={28}
        label="Tiefstand"
        value="−191,01 €"
      />
    </ChartSvg>
  );
}

/** Blueprint primitives (docs/design/BLUEPRINT.md §5) with every state. */
export function BlueprintShowcase() {
  const [month, setMonth] = useState(2);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  return (
    <div className="dev-blueprint">
      <PageHeader
        title="Seitenkopf"
        period={
          <PeriodStepper
            label={MONTHS[month] ?? ''}
            onPrevious={month > 0 ? () => setMonth(month - 1) : undefined}
            onNext={month < MONTHS.length - 1 ? () => setMonth(month + 1) : undefined}
            previousLabel="Vorheriger Monat"
            nextLabel="Nächster Monat"
          />
        }
        actions={
          <>
            <Button variant="ghost">Exportieren</Button>
            <Button variant="secondary">Investment</Button>
          </>
        }
      />

      <StatHero
        label="Frei bis Gehalt"
        sub="Stand 17.09. · Gehalt am 30.09."
        warning="Konto fällt am 29.09. unter null: 200 € umschichten"
      >
        <Amount cents={cents(-19101)} tone="critical" />
      </StatHero>

      <div className="dev-blueprint-grid">
        <SectionCard
          no={1}
          title="Beträge"
          link={
            <ActionLink as={AppLink} to="/dev/bauteile">
              Alle
            </ActionLink>
          }
        >
          <table className="dev-blueprint-table">
            <tbody>
              <tr>
                <th scope="row">Saldo, positiv</th>
                <td>
                  <Amount cents={cents(123456)} size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Saldo, negativ (Tinte)</th>
                <td>
                  <Amount cents={cents(-675375)} size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Nebenwert</th>
                <td>
                  <Amount cents={cents(4200)} tone="neutral" size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Handeln nötig</th>
                <td>
                  <Amount cents={cents(-169800)} tone="critical" size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Gedeckt</th>
                <td>
                  <Amount cents={cents(10500)} tone="ok" size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Abweichung, mehr</th>
                <td>
                  <Amount cents={cents(3150)} tone="delta" size="table" />
                </td>
              </tr>
              <tr>
                <th scope="row">Abweichung, weniger</th>
                <td>
                  <Amount cents={cents(-3150)} tone="delta" size="table" />
                </td>
              </tr>
            </tbody>
          </table>
          <p className="dev-blueprint-sizes">
            <Amount cents={cents(352300)} size="figure" whole />{' '}
            <Amount cents={cents(352300)} size="display" whole />
          </p>
        </SectionCard>

        <SectionCard no={2} title="Status">
          <p className="dev-blueprint-chips">
            <StatusChip state="ok" />
            <StatusChip state="open" />
            <StatusChip state="due" />
            <StatusChip state="critical">ohne Deckung</StatusChip>
          </p>
          <p className="dev-blueprint-chips">
            <StatusChip state="ok" since="vor 3 Tagen" />
            <StatusChip state="open" since="seit 21 Tagen" />
            <StatusChip state="due" since="in 2 Tagen" />
          </p>
        </SectionCard>

        <SectionCard
          no={3}
          title="Ein langer Titel bricht um und liegt nie unter dem Verweis"
          link={
            <ActionLink as={AppLink} to="/dev/bauteile">
              3 von 6 ohne Deckung auf dem Konto
            </ActionLink>
          }
        >
          <p>Der Verweis rutscht unter den Titel, wenn die Zeile voll ist.</p>
        </SectionCard>

        <SectionCard no={4} title="Diagramm-Beschriftung">
          <div ref={ref}>{width > 0 && <Annotations width={width} />}</div>
        </SectionCard>
      </div>
    </div>
  );
}
