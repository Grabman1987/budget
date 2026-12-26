import { useMemo } from 'react';
import { reportVerdict, type VerdictFacts, type VerdictMetric } from '@budget/domain';
import { useAmountPrivacy } from '@budget/ui';
import './verdict-line.css';

export function VerdictLine({
  facts,
  headline,
  testId = 'report-verdict',
}: {
  facts: VerdictFacts;
  headline?: VerdictMetric | undefined;
  testId?: string;
}) {
  const hidden = useAmountPrivacy();
  const { text, fact, templateId } = useMemo(
    () => reportVerdict(facts, { hidden }),
    [facts, hidden],
  );
  if (
    headline &&
    fact.type === 'summary' &&
    templateId !== 'partial-month-progress' &&
    !facts.details?.length &&
    headline.value === fact.value &&
    headline.unit === fact.unit &&
    (headline.label === fact.label ||
      headline.label.startsWith(`${fact.label} · `) ||
      (headline.label === 'Rest zum Monatsplan' && fact.label === 'Rest zum Plan') ||
      (facts.reportId === 'geldfluss' && fact.label === 'Übrig nach Geldfluss'))
  )
    return null;
  return (
    <p className="report-verdict" data-testid={testId}>
      {text}
    </p>
  );
}
