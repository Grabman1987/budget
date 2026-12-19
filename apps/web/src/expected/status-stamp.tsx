import { Ban, Check, Clock, TriangleAlert, X } from 'lucide-react';
import type { OccurrenceStatus } from './api';
import { statusLabel } from './expected-model';

/**
 * The status as a stamp: symbol and word, red only when the owner has to act. "Gestrichen" is a
 * deliberate plan change, so it stays neutral.
 */
export function StatusStamp({
  status,
  unconfirmed = false,
  alert,
  compact = false,
}: {
  status: OccurrenceStatus;
  /** A booking is known and waits for its confirmation. */
  unconfirmed?: boolean;
  alert: boolean;
  compact?: boolean;
}) {
  const label = statusLabel(status, unconfirmed);
  const Icon = unconfirmed
    ? TriangleAlert
    : status === 'received'
      ? Check
      : status === 'expected'
        ? Clock
        : status === 'missed'
          ? X
          : status === 'skipped'
            ? Ban
            : TriangleAlert;
  return (
    <span
      className={alert ? 'xp-status is-alert' : 'xp-status'}
      title={compact ? label : undefined}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      {compact ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}
