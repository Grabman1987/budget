import { Button, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import {
  contactDuplicateSplitIds,
  contactMovementGaps,
  internalContactKind,
  type ContactMovement,
  type OpenContactOutlay,
} from '@budget/domain';
import { useQuery } from '@tanstack/react-query';
import { HandCoins, Pencil } from 'lucide-react';
import { useId, useState } from 'react';
import { ReportTable } from '../reports/report-table';
import { request } from '../api/http';
import { BookingPanel } from '../ledger/booking-panel';
import { eur, longDay } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { ErrorNote, LoadingNote } from '../ledger/states';
import type { ListedBooking } from '../ledger/types';
import { AppLink } from '../shell/app-link';
import { contactBalanceLine, contactBalanceWords } from './contact-balance';
import {
  earmarkPairs,
  giftInfo,
  groupByMonth,
  outlaySettlement,
  statementRows,
  GIFT_RECEIVED_MEMO,
} from './contact-statement-rows';
import type { Statement } from './contacts-page';

const movementKind = (movement: ContactMovement) =>
  movement.memo?.startsWith('Ausgleich Kontakt')
    ? 'Ausgleich'
    : movement.amountCents < 0 &&
        movement.creditSourceSplitId &&
        movement.memo?.trim() === GIFT_RECEIVED_MEMO
      ? 'Geschenk erhalten'
      : movement.amountCents < 0
        ? 'Auslage'
        : 'Rückzahlung';
/** „Vorauszahlung Dezember 2026“ for a receipt marked as paid ahead; null otherwise. */
export const prepaymentLabel = (movement: ContactMovement) => {
  if (!movement.prepaymentFrom || !movement.prepaymentCents || movement.amountCents <= 0)
    return null;
  const month = new Intl.DateTimeFormat('de-AT', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${movement.prepaymentFrom}-01T00:00:00Z`));
  return `Vorauszahlung ${month}`;
};
const description = (movement: ContactMovement) =>
  maskMoneyText(movement.memo?.trim() || movementKind(movement));

const lineText = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Purpose of an advance (recorded), else the category the share stayed in; empty if none. */
const purposeOf = (movement: ContactMovement) =>
  lineText(
    maskMoneyText(
      movement.purposeName?.trim() || (movement.categoryId ? movement.categoryName : '') || '',
    ),
  );
export const noteOf = (movement: ContactMovement) =>
  lineText(maskMoneyText(movement.memo?.trim() || movement.bookingMemo?.trim() || ''));

/** Payee only; a repayment without payee shows the contact. No kind words, memo or category. */
export const recipient = (movement: ContactMovement, contactName: string) =>
  lineText(
    maskMoneyText(
      movement.payeeName?.trim() ||
        // Internal zero bookings (earmark, gift, write-off) have no payee by design.
        internalContactKind(movement) ||
        (movement.amountCents > 0 ? contactName : '') ||
        movement.memo?.trim() ||
        'Ohne Empfänger',
    ),
  );

const monthSummary = (name: string, balanceCents: number, current: boolean, title: string) => {
  const words = contactBalanceWords(balanceCents);
  const result =
    words.tone === 'plus'
      ? `${maskMoneyText(name)} schuldet dir ${words.amount}`
      : words.tone === 'minus'
        ? `Guthaben ${words.amount}`
        : 'ausgeglichen';
  return `${current ? 'Stand aktuell' : `Stand Ende ${title}`}: ${result}`;
};

/** One statement table: Datum, Empfänger, signed Betrag, Verrechnen. Presentation only. */
export function ContactMovementTable({
  statement,
  movements,
  title,
  caption,
  heading,
  headingId,
  onOpen,
  onGift,
  onAllocate,
  onCredit,
  register = false,
  totalCents,
  creditCents,
  prepaidCents,
  creditHref,
  carry = register,
  opening,
}: {
  register?: boolean;
  /** Month groups start with „Übertrag <Vormonat>“ (default: report register only). */
  carry?: boolean;
  /**
   * Start of the current settlement: this table shows „Eröffnungssaldo“ at its chronological start
   * when all its rows lie after `closing` (the movement where everything was zero; null = start).
   */
  opening?: { closing: ContactMovement | null };
  totalCents?: number;
  creditCents?: number;
  /** Remaining prepaid credit; its own footer line, not part of `creditCents`. */
  prepaidCents?: number;
  creditHref?: string;
  statement: Statement;
  movements: ContactMovement[];
  title: string;
  caption: string;
  heading?: string | false;
  headingId?: string;
  onOpen: (movement: ContactMovement) => void;
  onGift?: ((outlay: OpenContactOutlay) => void) | undefined;
  onAllocate?: ((receiptSplitId: string) => void) | undefined;
  /** #1445: opens „Guthaben verwenden“ for the credit this repayment left (free, category, gift). */
  onCredit?: ((receiptSplitId: string) => void) | undefined;
}) {
  useAmountPrivacy();
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'manual'>('idle');
  const fallbackId = useId();
  // A tick only marks a row; the gift dialog opens from its own explicit button.
  const [skippedIds, setSkippedIds] = useState<ReadonlySet<string>>(new Set());
  const { giftReceiptIds, giftedByOutlay } = giftInfo(statement);
  const model = statementRows(statement);
  const { monthEnd } = model;
  const { collapsedDebitIds, labels: earmarkLabels } = earmarkPairs(statement.movements);
  const duplicateIds = contactDuplicateSplitIds(statement.movements);
  const shown = movements.filter(
    (movement) => !giftReceiptIds.has(movement.splitId) && !collapsedDebitIds.has(movement.splitId),
  );
  /** Earmarks move no money: the amount stands in the text only. */
  const earmarkText = (label: string, movement: ContactMovement) =>
    maskMoneyText(`${label} · ${eur(Math.abs(movement.amountCents))}`);
  const monthly = register || carry;
  const indexOf = (movement: ContactMovement) =>
    statement.movements.findIndex((m) => m.splitId === movement.splitId);
  const closingMovement = opening?.closing ?? null;
  const showOpening =
    !!opening &&
    shown.length > 0 &&
    Math.min(...shown.map(indexOf)) > (closingMovement ? indexOf(closingMovement) : -1);
  const openingCents = closingMovement
    ? (model.bySplit.get(closingMovement.splitId)?.balanceCents ?? 0)
    : 0;
  const openingNote = closingMovement ? noteOf(closingMovement) : '';
  const openingText = `Eröffnungssaldo${closingMovement ? ` ${longDay(closingMovement.date)}` : ''}: ${eur(openingCents)}`;
  const carryText = (key: string) => {
    const previous = new Date(`${key}-01T00:00:00Z`);
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    return `Übertrag ${new Intl.DateTimeFormat('de-AT', { month: 'long', timeZone: 'UTC' }).format(previous)}: ${eur(model.balanceBeforeMonth(key))}`;
  };
  const sumsOf = (rows: readonly ContactMovement[]) => {
    const sums = { out: 0, back: 0, given: 0, received: 0 };
    for (const m of rows) {
      const row = model.bySplit.get(m.splitId);
      if (!row) continue;
      sums.out += row.ausgelegtCents;
      sums.back += row.zurueckCents;
      if (row.geschenkKind === 'given') sums.given += row.geschenkCents;
      if (row.geschenkKind === 'received') sums.received += row.geschenkCents;
    }
    return sums;
  };
  // Month grouping with a running balance belongs to the report; the detail page is already
  // split into month sections. The report reads newest first; balances stay chronological.
  const chronological = monthly ? groupByMonth(shown, monthEnd) : [];
  const firstKey = chronological[0]?.key;
  const groups = register
    ? chronological.reverse().map((group) => ({ ...group, rows: [...group.rows].reverse() }))
    : monthly
      ? chronological
      : [{ key: 'all', title: '', rows: shown, endBalanceCents: 0 }];
  const asOfMonth = statement.asOf.slice(0, 7);
  const name = statement.contact.name;
  const rowInfo = (movement: ContactMovement) => {
    const outlay = statement.outlays.find((row) => row.splitId === movement.splitId);
    const giftedCents = giftedByOutlay.get(movement.splitId) ?? 0;
    const waived = !!outlay && giftedCents > 0 && outlay.remainingCents === 0;
    const settlement = outlaySettlement(statement, movement.splitId);
    // Repayments (not gifts) that were allocated to this outlay: when did the contact settle it?
    const settlements = statement.receipts
      .filter(
        (row) =>
          !giftReceiptIds.has(row.receiptSplitId) &&
          row.allocations.some((a) => a.outlaySplitId === movement.splitId && a.amountCents > 0),
      )
      .flatMap((row) => {
        const receipt = statement.movements.find((m) => m.splitId === row.receiptSplitId);
        return receipt ? [receipt] : [];
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    return { outlay, giftedCents, waived, settlements, settlement };
  };
  const gifts = sumsOf(shown);
  // The Geschenk column only exists while the table holds a gift (dense rows, no empty column).
  const giftCol = shown.some((m) => (model.bySplit.get(m.splitId)?.geschenkCents ?? 0) > 0);
  // Rebuilt from current rows/privacy on every render and again at the explicit click.
  // An earlier unmasked copy is never retained as fallback state.
  const text = () =>
    [
      lineText(maskMoneyText(name)),
      title,
      ...(showOpening ? [[openingText, ...(openingNote ? [openingNote] : [])].join(' · ')] : []),
      ...groups.flatMap((group) => [
        ...(register ? [group.title] : []),
        ...(monthly && !(showOpening && group.key === firstKey) ? [carryText(group.key)] : []),
        ...group.rows.map((movement) => {
          const { settlement } = rowInfo(movement);
          const earmark = earmarkLabels.get(movement.splitId);
          const row = model.bySplit.get(movement.splitId)!;
          return [
            longDay(movement.date),
            earmark
              ? earmarkText(earmark.label, movement)
              : (prepaymentLabel(movement) ?? recipient(movement, name)),
            ...(purposeOf(movement) ? [`Zweck ${purposeOf(movement)}`] : []),
            ...(row.ausgelegtCents ? [`Ausgelegt ${eur(row.ausgelegtCents)}`] : []),
            ...(row.zurueckCents ? [`Zurück ${eur(row.zurueckCents)}`] : []),
            ...(row.geschenkCents
              ? [
                  `${row.geschenkKind === 'received' ? 'Geschenk erhalten' : 'Geschenk'} ${eur(row.geschenkCents)}`,
                ]
              : []),
            ...(settlement?.state === 'partial'
              ? [
                  `teilweise bezahlt ${eur(settlement.paidCents)} · Rest ${eur(settlement.remainingCents)}`,
                ]
              : []),
            ...(duplicateIds.has(movement.splitId) ? ['mögliche Doppelbuchung'] : []),
            `Stand ${eur(row.balanceCents)}`,
          ].join(' · ');
        }),
        ...(register
          ? [monthSummary(name, group.endBalanceCents, group.key === asOfMonth, group.title)]
          : []),
      ]),
      ...(totalCents !== undefined ? [`Offen: ${eur(totalCents)}`] : []),
      ...(gifts.given ? [`Geschenkt: ${eur(gifts.given)}`] : []),
      ...(gifts.received ? [`Geschenk erhalten: ${eur(gifts.received)}`] : []),
      `Gesamtsaldo bis ${longDay(statement.asOf)}: ${contactBalanceLine(statement.balanceCents)}`,
    ].join('\n');
  const copy = async () => {
    setCopyState('copying');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text());
      setCopyState('copied');
    } catch {
      setCopyState('manual');
    }
  };
  // Report amounts stay in quiet ink: neither direction signals action or success.
  const renderRow = (movement: ContactMovement) => {
    const { outlay, waived, settlements, settlement } = rowInfo(movement);
    const earmark = earmarkLabels.get(movement.splitId);
    const settledBy = settlements[settlements.length - 1];
    const repayment = statement.receipts.find((row) => row.receiptSplitId === movement.splitId);
    const bookingNote = movement.bookingMemo?.trim();
    const visible = earmark
      ? earmarkText(earmark.label, movement)
      : (prepaymentLabel(movement) ?? recipient(movement, name));
    const sourceLabel = [
      `${description(movement)} ${longDay(movement.date)} · ${movementKind(movement)}`,
      movement.payeeName && maskMoneyText(movement.payeeName),
      bookingNote && bookingNote !== movement.memo?.trim() && maskMoneyText(bookingNote),
      movement.categoryName && `Kategorie: ${maskMoneyText(movement.categoryName)}`,
    ]
      .filter(Boolean)
      .join(' ');
    const canGift =
      !!onGift && !!outlay && outlay.remainingCents > 0 && !outlay.creditSourceSplitId;
    const skipped = canGift && skippedIds.has(movement.splitId);
    const checkTitle = waived
      ? 'Als Geschenk übernommen, wird nicht mehr verrechnet'
      : canGift
        ? skipped
          ? 'Nicht ausgewählt: Mit „Als Geschenk“ kannst du die Auslage übernehmen'
          : 'Ausgewählt zum Verrechnen. Abwählen, um sie als Geschenk zu übernehmen'
        : outlay && outlay.creditSourceSplitId
          ? 'Aus Kontaktguthaben entstanden, hier nicht änderbar'
          : outlay && outlay.remainingCents === 0
            ? 'Bereits ausgeglichen, nichts mehr zu verrechnen'
            : !onGift
              ? 'In dieser Ansicht nicht änderbar'
              : 'Hier nicht änderbar';
    const kind = earmark ? 'Vormerkung' : movementKind(movement);
    const purpose = purposeOf(movement);
    const note = noteOf(movement);
    // Real-money rows since the current settlement need payee and note; a muted marker, no text.
    const gaps = contactMovementGaps(movement);
    const split = model.bySplit.get(movement.splitId);
    const outlayCents = split?.ausgelegtCents ?? 0;
    const backCents = split?.zurueckCents ?? 0;
    const giftCents = split?.geschenkCents ?? 0;
    const balance = split?.balanceCents;
    const giftText =
      giftCents > 0
        ? `${kind === 'Geschenk erhalten' ? 'Geschenk erhalten' : 'Geschenk'} ${eur(giftCents)}`
        : '';
    const allocated = repayment?.recorded ? repayment.allocations.length : 0;
    const status = waived
      ? 'Geschenk'
      : outlay
        ? outlay.remainingCents === 0
          ? settledBy
            ? null
            : 'erledigt'
          : settlement?.state === 'partial'
            ? `teilweise bezahlt ${eur(settlement.paidCents)} · Rest ${eur(settlement.remainingCents)}`
            : 'offen'
        : repayment?.recorded && (allocated > 0 || repayment.creditCents > 0)
          ? [
              allocated > 0 ? `deckt ${allocated} ${allocated === 1 ? 'Auslage' : 'Auslagen'}` : '',
              repayment.creditCents > 0 ? `+ Guthaben ${eur(repayment.creditCents)}` : '',
            ]
              .filter(Boolean)
              .join(' ')
          : '–';
    const openRow = (event: React.MouseEvent) => {
      // Controls inside the row keep their own action.
      if ((event.target as HTMLElement).closest('button, input, label, a')) return;
      onOpen(movement);
    };
    return (
      // The Empfänger cell holds the keyboard-accessible button; the row click is a pointer shortcut.
      <tr
        key={movement.splitId}
        className={`contact-row${waived ? ' contact-row-waived' : ''}`}
        onClick={openRow}
      >
        <td className="contact-date c-date">{longDay(movement.date)}</td>
        <td className="c-art">
          <span className="contact-art">{kind}</span>
        </td>
        <td className="c-payee">
          <button
            type="button"
            className="contact-source"
            data-contact-source={movement.splitId}
            data-kind={kind}
            aria-label={`Ursprungsbuchung öffnen · ${sourceLabel} · Kontaktanteil ${eur(movement.amountCents, { sign: true })}${sourceLabel.toLowerCase().includes(visible.toLowerCase()) ? '' : ` · ${visible}`}`}
            onClick={() => onOpen(movement)}
          >
            {visible}
          </button>
          {gaps?.payee && <span className="contact-gap">Empfänger fehlt</span>}
          {duplicateIds.has(movement.splitId) && (
            <span className="contact-gap">mögliche Doppelbuchung</span>
          )}
        </td>
        <td className="c-purpose" title={purpose || undefined}>
          {purpose}
        </td>
        <td className="c-note" title={note || undefined}>
          {note}
          {gaps?.note && <span className="contact-gap">Notiz fehlt</span>}
        </td>
        <td className="n contact-amount c-out">{outlayCents ? eur(outlayCents) : ''}</td>
        <td className="n contact-amount c-back">{backCents ? eur(backCents) : ''}</td>
        {giftCol && <td className="n contact-amount c-gift">{giftCents ? eur(giftCents) : ''}</td>}
        <td className="n c-bal">{balance === undefined ? '' : eur(balance)}</td>
        <td
          className="c-status"
          title={
            settlement && settlement.payers.length > 0
              ? `Bezahlt durch: ${settlement.payers.map((p) => `${longDay(p.date)} ${eur(p.amountCents)}`).join(', ')}`
              : undefined
          }
        >
          {status === null && settledBy ? (
            <button
              type="button"
              className="contact-settled-link"
              data-contact-settled={movement.splitId}
              // The accessible name starts with the visible text (axe label-content-name-mismatch).
              aria-label={`erledigt ${settledBy.date.slice(8, 10)}.${settledBy.date.slice(5, 7)}. – Rückzahlung vom ${longDay(settledBy.date)} öffnen`}
              onClick={() => onOpen(settledBy)}
            >
              erledigt {settledBy.date.slice(8, 10)}.{settledBy.date.slice(5, 7)}.
            </button>
          ) : status === '–' ? (
            <span className="contact-status-none">–</span>
          ) : (
            status
          )}
          {repayment && repayment.allocatable !== false && onAllocate && (
            <Button
              variant="ghost"
              className="contact-allocate"
              aria-label="Zuordnung ändern"
              title="Zuordnung ändern"
              onClick={() => onAllocate(movement.splitId)}
            >
              <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          )}
          {repayment?.recorded &&
            repayment.creditCents > 0 &&
            onCredit &&
            (statement.creditChoices ?? []).some((c) => c.receiptSplitId === movement.splitId) && (
              // Icon-sized like „Zuordnung ändern“ beside it, so the status column stays narrow.
              <Button
                variant="ghost"
                className="contact-allocate contact-credit-use"
                aria-label="Guthaben verwenden"
                title="Guthaben verwenden"
                onClick={() => onCredit(movement.splitId)}
              >
                <HandCoins size={14} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            )}
        </td>
        <td className="contact-settle c-settle">
          {outlay ? (
            <>
              <label className="contact-settle-box" title={checkTitle}>
                <input
                  type="checkbox"
                  checked={!waived && !skipped}
                  disabled={!canGift}
                  aria-label={`${description(movement)} verrechnen`}
                  onChange={() =>
                    setSkippedIds((previous) => {
                      const next = new Set(previous);
                      if (!next.delete(movement.splitId)) next.add(movement.splitId);
                      return next;
                    })
                  }
                />
              </label>
              {skipped && onGift && (
                <Button
                  variant="ghost"
                  className="contact-gift-action"
                  onClick={() => onGift(outlay)}
                >
                  Als Geschenk …
                </Button>
              )}
            </>
          ) : (
            <span
              className="contact-settle-none"
              title="Rückzahlungen werden nicht verrechnet, sie gleichen Auslagen aus"
              aria-label="Nicht verrechenbar"
            >
              –
            </span>
          )}
        </td>
        {/* Phone only, last so column positions stay: Datum · Zweck · Notiz in one line. */}
        <td className="c-meta">
          {[longDay(movement.date), purpose, note, giftText].filter(Boolean).join(' · ')}
        </td>
      </tr>
    );
  };
  const monthSums = (group: { rows: ContactMovement[] }) => {
    const sums = sumsOf(group.rows);
    return { ...sums, gift: sums.given + sums.received };
  };
  /** Carry row: the balance brought into the month, or the start of the current settlement. */
  const carryRow = (key: string, opens: boolean) => (
    <tr className="contact-carry" key={`carry-${key}`}>
      <td className="c-date" colSpan={5}>
        <span className="contact-carry-text">{opens ? openingText : carryText(key)}</span>
        {opens && openingNote && <span className="contact-carry-note"> · {openingNote}</span>}
        {opens && closingMovement && (
          <button
            type="button"
            className="contact-settled-link contact-carry-link"
            data-contact-opening={closingMovement.splitId}
            aria-label={`Buchung öffnen · Eröffnungssaldo vom ${longDay(closingMovement.date)}`}
            onClick={() => onOpen(closingMovement)}
          >
            Buchung öffnen
          </button>
        )}
      </td>
      <td className="n c-out" />
      <td className="n c-back" />
      {giftCol && <td className="n c-gift" />}
      <td className="n c-bal" />
      <td className="c-status" />
      <td className="c-settle" />
    </tr>
  );
  const rows = (
    <>
      <thead>
        <tr>
          <th scope="col" className="c-date">
            Datum
          </th>
          <th scope="col" className="c-art">
            Art
          </th>
          <th scope="col" className="c-payee">
            Empfänger
          </th>
          <th scope="col" className="c-purpose">
            Zweck
          </th>
          <th scope="col" className="c-note">
            Notiz
          </th>
          <th scope="col" className="n c-out">
            Ausgelegt
          </th>
          <th scope="col" className="n c-back">
            Zurück
          </th>
          {giftCol && (
            <th scope="col" className="n c-gift">
              Geschenk
            </th>
          )}
          <th scope="col" className="n c-bal">
            Stand
          </th>
          <th scope="col" className="c-status">
            Status
          </th>
          <th
            scope="col"
            className="contact-settle-head c-settle"
            title="Haken: wird mit Rückzahlungen verrechnet. Ohne Haken: als Geschenk übernehmen. Rückzahlungen, Geschenke und bereits ausgeglichene Auslagen haben keinen änderbaren Haken."
          >
            Verrechnen
          </th>
        </tr>
      </thead>
      {groups.map((group) => {
        const sums = monthSums(group);
        const opens = showOpening && group.key === firstKey;
        const carryNode = monthly && group.rows.length > 0 ? carryRow(group.key, opens) : null;
        return (
          <tbody key={group.key}>
            {register && group.rows.length > 0 && (
              <tr className="contact-month-head">
                <td className="c-date">{group.title}</td>
                <td className="c-art" />
                <td className="c-payee" />
                <td className="c-purpose" />
                <td className="c-note" />
                <td className="n c-out">{sums.out ? eur(sums.out) : ''}</td>
                <td className="n c-back">{sums.back ? eur(sums.back) : ''}</td>
                {giftCol && <td className="n c-gift">{sums.gift ? eur(sums.gift) : ''}</td>}
                <td className="n c-bal">{eur(group.endBalanceCents)}</td>
                <td className="c-status" />
                <td className="c-settle" />
              </tr>
            )}
            {/* Chronological start of the group: top, or bottom in the newest-first register. */}
            {!register && carryNode}
            {group.rows.map(renderRow)}
            {register && carryNode}
          </tbody>
        );
      })}
      {(totalCents !== undefined || gifts.given > 0 || gifts.received > 0) && (
        <tfoot>
          {[
            ...(totalCents !== undefined
              ? [{ label: 'Offen:', cents: totalCents, key: 'open' }]
              : []),
            ...(creditCents ? [{ label: 'Guthaben:', cents: creditCents, key: 'credit' }] : []),
            ...(prepaidCents
              ? [{ label: 'Vorauszahlung:', cents: prepaidCents, key: 'prepaid' }]
              : []),
            ...(gifts.given > 0 ? [{ label: 'Geschenkt:', cents: gifts.given, key: 'given' }] : []),
            ...(gifts.received > 0
              ? [{ label: 'Geschenk erhalten:', cents: gifts.received, key: 'received' }]
              : []),
          ].map((line) => (
            <tr className="contact-foot" key={line.key}>
              <th scope="row" className="c-date">
                {line.label}
                {line.key === 'open' && <span className="sr-only"> von {maskMoneyText(name)}</span>}
              </th>
              <td className="c-art" />
              <td className="c-payee" />
              <td className="c-purpose" />
              <td className="c-note" />
              <td className="c-out" />
              <td className="c-back" />
              {giftCol && (
                <td className="n c-gift">
                  {line.key === 'given' || line.key === 'received' ? eur(line.cents) : ''}
                </td>
              )}
              <td className="n c-bal">
                {line.key === 'given' || line.key === 'received' ? '' : eur(line.cents)}
              </td>
              <td className="c-status">
                {line.key === 'credit' && creditHref && (
                  <AppLink to={creditHref}>Guthaben ändern</AppLink>
                )}
              </td>
              <td className="c-settle" />
            </tr>
          ))}
        </tfoot>
      )}
    </>
  );
  return (
    <div className="contact-statement-section">
      <div className="contact-section-tools">
        {heading !== false && <h3 id={headingId}>{heading ?? title}</h3>}
        <Button
          variant="ghost"
          disabled={copyState === 'copying'}
          aria-label={`Abschnitt kopieren: ${title}`}
          onClick={() => void copy()}
        >
          Abschnitt kopieren
        </Button>
        {copyState !== 'idle' && (
          <span role="status">
            {copyState === 'copying'
              ? 'Wird kopiert …'
              : copyState === 'copied'
                ? 'Abschnitt kopiert.'
                : 'Kopieren nicht möglich. Text bitte manuell kopieren.'}
          </span>
        )}
      </div>
      {copyState === 'manual' && (
        <div className="contact-copy-fallback">
          <label htmlFor={fallbackId}>Text zum Kopieren</label>
          <textarea
            id={fallbackId}
            readOnly
            rows={Math.min(movements.length + 3, 10)}
            value={text()}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
      {register ? (
        <ReportTable
          caption={caption}
          regionLabel={caption}
          className="contact-ledger contact-report-register"
        >
          {rows}
        </ReportTable>
      ) : (
        <table className="contacts-table contact-ledger contact-movements">
          <caption className="sr-only">{caption}</caption>
          {rows}
        </table>
      )}
    </div>
  );
}

export interface ContactSourceOpening {
  movement: ContactMovement;
  generation: number;
}

/** Fresh whole-booking GET per explicit opening; standard editor owns Save and audited Undo. */
export function ContactBookingSource({
  opening,
  onClose,
}: {
  opening: ContactSourceOpening | null;
  onClose: () => void;
}) {
  useAmountPrivacy();
  const sourceId = opening?.movement.bookingId ?? null;
  const source = useQuery({
    queryKey: [...LEDGER_KEY, 'contact-source', sourceId, opening?.generation],
    gcTime: 0,
    enabled: sourceId !== null,
    queryFn: () =>
      request<{ booking: ListedBooking }>('GET', `/api/bookings/${encodeURIComponent(sourceId!)}`),
  });
  return (
    <>
      {opening && (
        <div className="contact-source-status">
          <p className="contacts-note">
            Im Auszug steht der Kontaktanteil. Der Buchungsdialog zeigt die gesamte Zahlung mit
            allen Zeilen.
          </p>
          {source.isPending && <LoadingNote what="Ursprungsbuchungen" />}
          {source.isError && (
            <ErrorNote
              what="Ursprungsbuchungen"
              error={source.error}
              onRetry={() => void source.refetch()}
            />
          )}
          {!source.data && (
            <Button variant="ghost" onClick={onClose}>
              Öffnen abbrechen
            </Button>
          )}
        </div>
      )}
      <BookingPanel
        state={opening && source.data ? { mode: 'edit', booking: source.data.booking } : null}
        onClose={onClose}
      />
    </>
  );
}
