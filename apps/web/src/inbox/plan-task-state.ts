import { useQuery } from '@tanstack/react-query';
import { overspentEnvelopes } from '@budget/domain';
import { budgetQuery } from '../budget/budget-api';
import { useMonth } from '../shell/use-month';

/** Open plan problems of the month. */
export interface PlanTaskState {
  month: string;
  /** Zu verteilen of the month; negative = zu viel zugewiesen. */
  assignmentCents: number | undefined;
  overspentCount: number;
  /** Ungedeckt aus dem Vormonat (the Plan month summary figure); 0 when none. */
  uncoveredCents?: number | undefined;
}

/**
 * Read from the month plan alone (#1477): Heute counts the same `overspentEnvelopes` of the same
 * month, but its read model is the most expensive one and was re-derived after every review action.
 */
export function usePlanTaskState(enabled: boolean): PlanTaskState | undefined {
  const [month] = useMonth();
  const budget = useQuery({ ...budgetQuery(month), enabled });
  if (
    !enabled ||
    budget.isError ||
    budget.isPlaceholderData ||
    budget.data?.summary?.month !== month
  )
    return undefined;
  return {
    month,
    assignmentCents: budget.data.summary.toBeAssignedCents,
    uncoveredCents: budget.data.summary.uncoveredCents,
    overspentCount: overspentEnvelopes(budget.data.summary).length,
  };
}
