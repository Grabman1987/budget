import type { assignmentSuggestions } from '@budget/db';
import { Button, useToast } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { request } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import { errorText } from '../ledger/labels';
import { lookupsQuery, payeesQuery, accountsQuery } from '../ledger/queries';
import { AssignmentEditor } from './rule-editor';
import { bookingAssignmentQuery, learnAssignment } from './api';
import { BookingReleaseQuestion } from '../ledger/booking-release-question';
import type { AssignmentRuleInput } from '@budget/domain';

export function AssignmentSummary({
  rule,
}: {
  rule: ReturnType<typeof assignmentSuggestions>[number];
}) {
  const lookups = useQuery(lookupsQuery()),
    payees = useQuery(payeesQuery()),
    accounts = useQuery(accountsQuery());
  // Only an explicit null means "no category"; an id that is not resolved (yet) shows no name.
  const category = (id: string | null) =>
    id === null
      ? 'Ohne Kategorie / Zu verteilen'
      : lookups.data
        ? (lookups.data.categories.find((c) => c.id === id)?.name ?? 'nicht verfügbar')
        : '…';
  const a = rule.actions;
  return (
    <div className="assignment-review">
      <strong>
        {rule.id.startsWith('inbox-learn:') ? `wie zuletzt bei ${rule.name}` : rule.name}
      </strong>
      {a.payeeId !== undefined && (
        <span>
          Empfänger: {payees.data?.payees.find((p) => p.id === a.payeeId)?.name ?? 'entfernen'}
        </span>
      )}
      {a.categoryId !== undefined && <span>Kategorie: {category(a.categoryId)}</span>}
      {a.incomeTypeId && (
        <span>
          Einnahmeart:{' '}
          {lookups.data?.incomeTypes.find((v) => v.id === a.incomeTypeId)?.name ??
            'nicht verfügbar'}
        </span>
      )}
      {a.accountId && (
        <span>
          Konto:{' '}
          {accounts.data?.accounts.find((v) => v.id === a.accountId)?.name ?? 'nicht verfügbar'}
        </span>
      )}
      {a.splits?.map((s, i) => (
        <span key={i}>
          Split: {category(s.categoryId)} · {s.weightBp / 100} %
        </span>
      ))}
      {a.transferAccountId && (
        <span>
          Umbuchung:{' '}
          {accounts.data?.accounts.find((v) => v.id === a.transferAccountId)?.name ??
            'Gegenkonto nicht verfügbar'}
        </span>
      )}
      {a.memo !== undefined && <span>Notiz: {a.memo || 'entfernen'}</span>}
      {rule.unavailable && <p role="alert">{rule.unavailable}</p>}
    </div>
  );
}

export function BookingAssignmentReview({
  id,
  onApplied,
  onPrepared,
}: {
  id: string;
  onApplied?: ((canLearn: boolean) => void) | undefined;
  onPrepared?:
    ((rule: ReturnType<typeof assignmentSuggestions>[number] | undefined) => void) | undefined;
}) {
  const query = useQuery(bookingAssignmentQuery(id));
  const [rejected, setRejected] = useState(false),
    [busy, setBusy] = useState(false),
    [releasing, setReleasing] = useState(false);
  const write = useBudgetWrite();
  const rule = query.data?.suggestions[0];
  const reviewedOn = query.data?.reviewedOn ?? null;
  const apply = (release: boolean) => {
    if (!rule) return;
    setBusy(true);
    void write(
      () =>
        request<{ groupId: string }>(
          'POST',
          '/api/assignment-rules/bookings/' + encodeURIComponent(id) + '/apply',
          { ruleId: rule.id, revision: rule.revision, ...(release ? { release: true } : {}) },
        ),
      () => 'Zuordnungsvorschlag übernommen.',
    )
      .then((r) => {
        if (r)
          onApplied?.(
            !rule.actions.transferAccountId && !!(rule.actions.categoryId || rule.actions.splits),
          );
      })
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    onPrepared?.(!rejected && !query.isError && !rule?.unavailable ? rule : undefined);
  }, [onPrepared, rejected, query.isError, rule]);
  if (!rule || rejected) return null;
  return (
    <section className="assignment-review" aria-label="Zuordnungsvorschlag">
      <AssignmentSummary rule={rule} />
      <Button
        variant="primary"
        disabled={busy || releasing || !!rule.unavailable}
        onClick={() => (reviewedOn ? setReleasing(true) : apply(false))}
      >
        {rule.id.startsWith('inbox-learn:') ? 'Übernehmen' : 'Vorschlag übernehmen'}
      </Button>
      <Button variant="ghost" onClick={() => setRejected(true)}>
        Vorschlag ablehnen
      </Button>
      {releasing && reviewedOn && (
        <BookingReleaseQuestion
          reconciled={false}
          reviewedOn={[reviewedOn]}
          onCancel={() => setReleasing(false)}
          onConfirm={() => {
            setReleasing(false);
            apply(true);
          }}
        />
      )}
    </section>
  );
}

export function AssignmentLearnOffer({
  bookingId,
  transfer = false,
}: {
  bookingId: string;
  transfer?: boolean;
}) {
  const [draft, setDraft] = useState<AssignmentRuleInput | null>(null),
    [busy, setBusy] = useState(false);
  const toast = useToast();
  const write = useBudgetWrite();
  const [savedFor, setSavedFor] = useState<string>();
  if (savedFor === bookingId) return null;
  return (
    <>
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          if (transfer) {
            void write(
              async () => {
                const { draft } = await learnAssignment(bookingId);
                if (!draft.actions.transferAccountId)
                  throw new Error('Umbuchung ist nicht mehr verfügbar.');
                return request<{ groupId: string }>('POST', '/api/assignment-rules', draft);
              },
              () => 'Umbuchungsregel gespeichert.',
            )
              .then((result) => {
                if (result) setSavedFor(bookingId);
              })
              .finally(() => setBusy(false));
            return;
          }
          void learnAssignment(bookingId)
            .then(
              (r) => setDraft(r.draft),
              (e: unknown) => toast.show({ message: errorText(e) }),
            )
            .finally(() => setBusy(false));
        }}
      >
        {transfer ? 'Immer so buchen' : 'Regel daraus erstellen'}
      </Button>
      {draft && <AssignmentEditor initial={draft} onClose={() => setDraft(null)} />}
    </>
  );
}
