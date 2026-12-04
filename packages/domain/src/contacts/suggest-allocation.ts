import type { ContactAllocation, OpenContactOutlay } from './index';

export type AllocationReason =
  { kind: 'amount' } | { kind: 'keyword'; keyword: string } | { kind: 'date' } | { kind: 'oldest' };

export interface SuggestedAllocation extends ContactAllocation {
  reason: AllocationReason;
}

/** One repayment, or one note-carrying line of a payment with several contact splits. */
export interface AllocationSuggestionLine {
  amountCents: number;
  note?: string | null | undefined;
}

type SuggestionOutlay = Pick<
  OpenContactOutlay,
  'splitId' | 'date' | 'remainingCents' | 'memo' | 'bookingMemo' | 'payeeName' | 'purposeName'
>;

/** A receipt dated within this many days of an outlay counts as "nearest date" (rule 3). */
export const NEAREST_DATE_WINDOW_DAYS = 7;

const GENERIC_WORDS = new Set(['rückzahlung', 'zahlung', 'überweisung', 'danke', 'rueckzahlung']);

const wordsOf = (text: string | null | undefined) =>
  new Set(
    (text ?? '')
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((word) => word.length >= 4 && !GENERIC_WORDS.has(word)),
  );

const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/**
 * Proposal only: which open outlays a repayment most likely pays. Per line, in this order:
 * 1) an outlay with exactly the line amount left, 2) an outlay whose note, payee or purpose shares
 * a word of at least four letters with the line note, 3) the outlay nearest to the receipt date
 * (within `NEAREST_DATE_WINDOW_DAYS`), 4) the oldest open outlay. A line larger than the chosen
 * outlay continues with the next pick; whatever no open outlay can take stays credit. Nothing is
 * stored: the owner confirms through the normal save path (`allocateContactReceipt` validates).
 */
export function suggestContactAllocation(
  openOutlays: readonly SuggestionOutlay[],
  receipt: { date: string; amountCents: number; note?: string | null | undefined },
  lines: readonly AllocationSuggestionLine[] = [
    { amountCents: receipt.amountCents, note: receipt.note },
  ],
): { allocations: SuggestedAllocation[]; creditCents: number } {
  const left = new Map(
    openOutlays.filter((o) => o.remainingCents > 0).map((o) => [o.splitId, o.remainingCents]),
  );
  const open = () =>
    [...openOutlays]
      .filter((o) => (left.get(o.splitId) ?? 0) > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
  const result = new Map<string, SuggestedAllocation>();
  let allocated = 0;
  const lineTotal = lines.reduce((sum, l) => sum + Math.max(0, l.amountCents), 0);
  // Lines that do not add up to the receipt would invent money: scale nothing, cap at the receipt.
  let budget = Math.min(receipt.amountCents, lineTotal);
  for (const line of lines) {
    let rest = Math.min(Math.max(0, line.amountCents), budget);
    const noteWords = wordsOf(line.note);
    while (rest > 0) {
      const candidates = open();
      if (candidates.length === 0) break;
      let pick: SuggestionOutlay | undefined;
      let reason: AllocationReason = { kind: 'oldest' };
      pick = candidates.find((o) => left.get(o.splitId) === rest);
      if (pick) reason = { kind: 'amount' };
      if (!pick && noteWords.size > 0)
        for (const o of candidates) {
          const keyword = [
            ...wordsOf(
              `${o.memo ?? ''} ${o.bookingMemo ?? ''} ${o.payeeName ?? ''} ${o.purposeName ?? ''}`,
            ),
          ].find((word) => noteWords.has(word));
          if (keyword) {
            pick = o;
            reason = { kind: 'keyword', keyword };
            break;
          }
        }
      if (!pick) {
        const day = dayNumber(receipt.date);
        const near = candidates
          .map((o) => ({ o, gap: Math.abs(dayNumber(o.date) - day) }))
          .filter(({ gap }) => gap <= NEAREST_DATE_WINDOW_DAYS)
          .sort((a, b) => a.gap - b.gap || a.o.date.localeCompare(b.o.date))[0];
        if (near) {
          pick = near.o;
          reason = { kind: 'date' };
        }
      }
      if (!pick) pick = candidates[0]!;
      const take = Math.min(rest, left.get(pick.splitId)!);
      left.set(pick.splitId, left.get(pick.splitId)! - take);
      rest -= take;
      allocated += take;
      budget -= take;
      const existing = result.get(pick.splitId);
      if (existing) existing.amountCents += take;
      else result.set(pick.splitId, { outlaySplitId: pick.splitId, amountCents: take, reason });
    }
    // Unplaceable remainder of this line is credit; it must not be spent on later lines.
    budget -= rest;
  }
  return { allocations: [...result.values()], creditCents: receipt.amountCents - allocated };
}
