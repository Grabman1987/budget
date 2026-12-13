import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { InstrumentV3 } from './instrument-v3';
import {
  useAmountPrivacy,
  Button,
  FormDialog,
  Field,
  TextInput,
  useToast,
  maskMoneyText,
} from '@budget/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../api/http';
import { undoGroup } from '../ledger/api';
import { errorText } from '../ledger/labels';
import { LoadingNote, ErrorNote } from '../ledger/states';
import { AppLink } from '../shell/app-link';
import { instrumentQuery, type PortfolioPosition, type SecurityRecord } from './portfolio-api';
import { basisReason, moneyText, quoteStand, quoteText, unitsText } from './portfolio-format';
import { InstrumentForm, INSTRUMENT_KIND } from './instrument-form';
import { TradeHistory } from './trade-history';
import { PriceHistory, useInstrumentHistory } from './price-history';
import type { Period } from '@budget/domain';
import { longDay } from '../ledger/format';

export function InstrumentPanel({
  id,
  initialKind,
  position: currentPosition,
  asOf,
  historyPeriod = 'YTD',
  onClose,
  onSelect,
  positionState: initialPositionState,
  onRetryPositions,
  onTrade,
}: {
  id: string;
  initialKind?: SecurityRecord['kind'] | undefined;
  position?: PortfolioPosition | undefined;
  asOf?: string | undefined;
  historyPeriod?: Period | undefined;
  onClose: () => void;
  onSelect: (id?: string, replace?: boolean) => void;
  positionState: 'loading' | 'unavailable' | 'ready';
  onRetryPositions: () => void;
  onTrade: (id: string) => void;
}) {
  useAmountPrivacy();
  const creating = id === 'neu';
  const history = useInstrumentHistory(creating ? '' : id, asOf, historyPeriod);
  const historyView = history.query.isError ? undefined : history.query.data?.history;
  const position = historyView?.position ?? undefined;
  const positionState = !asOf
    ? initialPositionState
    : history.query.isError || historyView?.unavailable === 'calculation_limit'
      ? 'unavailable'
      : history.query.isPending
        ? 'loading'
        : 'ready';
  const instrument = useQuery(instrumentQuery(creating ? '' : id));
  const [editing, setEditing] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [instrument.data?.security.id]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<'close' | 'edit' | 'trade' | 'navigation'>(
    'close',
  );
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const blockedDuringSaveRef = useRef(false);
  const setDirtyNow = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);
  const setSavingNow = useCallback((value: boolean) => {
    savingRef.current = value;
    setSaving(value);
  }, []);
  const blocker = useBlocker({
    shouldBlockFn: () => {
      if (savingRef.current) {
        blockedDuringSaveRef.current = true;
      }
      return dirtyRef.current || savingRef.current;
    },
    withResolver: true,
    enableBeforeUnload: () => dirtyRef.current || savingRef.current,
  });
  const { status: blockerStatus, reset: resetBlockedNavigation } = blocker;
  useEffect(() => {
    if (blockerStatus !== 'blocked') return;
    if (blockedDuringSaveRef.current || savingRef.current) {
      blockedDuringSaveRef.current = false;
      setAsking(false);
      resetBlockedNavigation();
      return;
    }
    setDiscardTarget('navigation');
    setAsking(true);
  }, [blockerStatus, resetBlockedNavigation, saving]);
  const [tradeTarget, setTradeTarget] = useState('neu');
  const openTrade = (target: string) => {
    if (savingRef.current || blocker.status === 'blocked') return;
    if (!dirtyRef.current) onTrade(target);
    else {
      setTradeTarget(target);
      setDiscardTarget('trade');
      setAsking(true);
    }
  };

  const close = () => {
    setDirtyNow(false);
    setAsking(false);
    setEditing(false);
    setQuoting(false);
    if (creating) onClose();
  };
  const beforeClose = () => {
    if (savingRef.current || blocker.status === 'blocked') return false;
    if (!dirtyRef.current) return true;
    setDiscardTarget('close');
    setAsking(true);
    return false;
  };
  return (
    <>
      {!creating && instrument.isPending && <LoadingNote what="Instrumentdaten" />}
      {!creating && instrument.isError && (
        <ErrorNote
          what="Instrumentdaten"
          error={instrument.error}
          onRetry={() => void instrument.refetch()}
        />
      )}
      {!creating &&
        instrument.data &&
        (REDESIGN_ENABLED ? (
          <InstrumentV3
            security={instrument.data.security}
            position={position}
            state={positionState}
            history={history}
            asOf={asOf}
            period={historyPeriod}
            heading={heading}
            saving={saving}
            canQuote={!!asOf && !!currentPosition}
            onTrade={openTrade}
            onQuote={() => setQuoting(true)}
            onEdit={() => {
              if (dirty) {
                setDiscardTarget('edit');
                setAsking(true);
              } else setEditing(true);
            }}
            onRetry={() => {
              if (!asOf) onRetryPositions();
              else void history.query.refetch();
            }}
          />
        ) : (
          <section className="instrument-detail" aria-label={instrument.data.security.name}>
            <h2 tabIndex={-1} ref={heading}>
              {instrument.data.security.name}
            </h2>

            <dl className="instrument-metadata">
              <div>
                <dt>Art</dt>
                <dd>{INSTRUMENT_KIND[instrument.data.security.kind]}</dd>
              </div>
              <div>
                <dt>Währung</dt>
                <dd>{instrument.data.security.currency}</dd>
              </div>
              <div>
                <dt>ISIN</dt>
                <dd>{instrument.data.security.isin ?? '—'}</dd>
              </div>
              <div>
                <dt>Symbol</dt>
                <dd>{instrument.data.security.symbol ?? '—'}</dd>
              </div>
            </dl>
            <div className="instrument-detail-actions">
              <Button
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  if (dirty) {
                    setDiscardTarget('edit');
                    setAsking(true);
                  } else setEditing(true);
                }}
              >
                Stammdaten bearbeiten
              </Button>
              <Button variant="primary" disabled={saving} onClick={() => openTrade('neu')}>
                Handel erfassen
              </Button>
            </div>
            <div className="instrument-layout">
              <div className="instrument-valuation">
                {!position && positionState === 'loading' && <LoadingNote what="Bestände" />}
                {!position && positionState === 'unavailable' && (
                  <ErrorNote
                    what="Bestände"
                    error={history.query.error}
                    onRetry={() => {
                      if (!asOf) onRetryPositions();
                      else void history.query.refetch();
                    }}
                  />
                )}
                {!position && positionState === 'ready' && (
                  <p className="vnote">
                    {historyView?.to && historyView.to !== asOf
                      ? 'Dieses Instrument hat am gewählten Stichtag keinen Bestand.'
                      : 'Dieses Instrument hat keinen aktuellen Bestand.'}
                  </p>
                )}
                {position && (
                  <>
                    <h3>Kurs</h3>
                    <p className="instrument-quote">
                      {quoteText(position?.quote ?? null)}
                      <small>{quoteStand(position?.quote ?? null)}</small>
                    </p>
                  </>
                )}
                <PriceHistory key={id} securityId={id} controller={history} />
                {position && (
                  <>
                    <h3>Bestand je Konto</h3>
                    {historyView && (
                      <p className="vnote">
                        Stichtag {longDay(historyView.to)} · dieselbe Bewertung wie im Wertverlauf.
                      </p>
                    )}
                    <table className="instrument-accounts">
                      <caption className="sr-only">
                        Bestand des Instruments je Konto und Plattform
                      </caption>
                      <thead>
                        <tr>
                          <th>Konto / Plattform</th>
                          <th className="num">Stück / Wert</th>
                        </tr>
                      </thead>
                      <tbody>
                        {position.accounts.map((a) => (
                          <tr key={a.accountId}>
                            <th scope="row">
                              <AppLink to={`/konten/${encodeURIComponent(a.accountId)}`}>
                                {a.name}
                              </AppLink>
                              <small>{a.institution ?? 'Kein Institut zugeordnet'}</small>
                            </th>
                            <td className="num">
                              {unitsText(a.unitsE8)}
                              <small>
                                {a.valueCents === null
                                  ? a.valueStatus === 'missing_price'
                                    ? 'Kurs fehlt'
                                    : 'Wechselkurs fehlt'
                                  : `${moneyText(a.valueCents)}${a.valueStatus === 'estimated' ? ' · geschätzt' : ''}`}
                              </small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="vnote">
                      {position.costCents === null
                        ? basisReason(position.accounts)
                        : `Einstand ${moneyText(position.costCents)}`}{' '}
                      · Wertzuwachs {moneyText(position.gainCents)}
                    </p>
                  </>
                )}
              </div>
              <div className="instrument-transactions">
                <TradeHistory securityId={id} onEdit={openTrade} disabled={saving} />
                {asOf && currentPosition && (
                  <Button variant="ghost" disabled={saving} onClick={() => setQuoting(true)}>
                    Kurs eintragen
                  </Button>
                )}
              </div>
            </div>
          </section>
        ))}
      <FormDialog
        open={creating || editing || quoting}
        title={
          creating ? 'Instrument anlegen' : editing ? 'Stammdaten bearbeiten' : 'Kurs eintragen'
        }
        onClose={close}
        beforeClose={beforeClose}
      >
        {(creating || editing || quoting) && (
          <>
            <div className="bk-head">
              <h2>
                {creating
                  ? 'Instrument anlegen'
                  : editing
                    ? 'Stammdaten bearbeiten'
                    : 'Kurs eintragen'}
              </h2>
              <Button
                variant="ghost"
                onClick={() => {
                  if (beforeClose()) close();
                }}
              >
                Schließen
              </Button>
            </div>
            <div className="bk-body">
              {quoting && asOf && instrument.data ? (
                <ManualQuote
                  key={id}
                  securityId={id}
                  currency={instrument.data.security.currency}
                  asOf={asOf}
                  onDirty={setDirtyNow}
                  onBusy={setSavingNow}
                  onSaved={close}
                />
              ) : (
                <InstrumentForm
                  initialKind={initialKind}
                  key={id}
                  security={creating ? undefined : instrument.data?.security}
                  effectiveDay={asOf}
                  onDirty={setDirtyNow}
                  onSaved={(security) => {
                    setDirtyNow(false);
                    setSavingNow(false);
                    setAsking(false);
                    setEditing(false);
                    onSelect(security.id, creating);
                  }}
                  onSelect={onSelect}
                  onBusy={setSavingNow}
                />
              )}
              {asking && (
                <div className="instrument-discard" role="alert">
                  <p>
                    {creating || editing
                      ? 'Ungespeicherte Angaben verwerfen?'
                      : 'Ungespeicherten Kurs verwerfen?'}
                  </p>
                  <Button
                    variant="secondary"
                    disabled={saving}
                    onClick={() => {
                      setAsking(false);
                      if (discardTarget === 'navigation' && blocker.status === 'blocked')
                        blocker.reset();
                    }}
                  >
                    Weiter bearbeiten
                  </Button>
                  <Button
                    disabled={saving}
                    variant="ghost"
                    onClick={() => {
                      if (discardTarget === 'edit') {
                        setDirtyNow(false);
                        setAsking(false);
                        setQuoting(false);
                        setEditing(true);
                      } else if (discardTarget === 'trade') {
                        setDirtyNow(false);
                        setAsking(false);
                        onTrade(tradeTarget);
                      } else if (discardTarget === 'navigation' && blocker.status === 'blocked') {
                        setDirtyNow(false);
                        setAsking(false);
                        blocker.proceed();
                      } else close();
                    }}
                  >
                    Verwerfen
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </FormDialog>
    </>
  );
}
function ManualQuote({
  securityId,
  currency,
  asOf,
  onDirty,
  onBusy,
  onSaved,
}: {
  securityId: string;
  currency: string;
  asOf: string;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: () => void;
}) {
  useAmountPrivacy();
  const [date, setDate] = useState(asOf);
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries();
  const undo = (groupId: string, redo = false) =>
    void undoGroup(groupId).then(
      async (result) => {
        await refresh();
        toast.show({
          message: redo ? 'Wiederholt.' : 'Rückgängig gemacht.',
          actionLabel: redo ? 'Rückgängig' : 'Wiederholen',
          onAction: () => undo(result.groupId, !redo),
        });
      },
      (err: unknown) => toast.show({ message: errorText(err) }),
    );
  const save = async () => {
    if (busy) return;
    const decimal = price.trim().replace(',', '.');
    if (!/^\d+(\.\d{1,6})?$/.test(decimal) || !/[1-9]/.test(decimal)) {
      setError('Positiven Kurs mit höchstens sechs Nachkommastellen eingeben.');
      return;
    }
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      const result = await request<{ groupId: string }>(
        'PUT',
        `/api/securities/${encodeURIComponent(securityId)}/prices/${encodeURIComponent(date)}`,
        { price: decimal },
      );
      setPrice('');
      onDirty(false);
      void refresh().catch(() => undefined);
      toast.show({
        message: 'Manueller Kurs gespeichert.',
        actionLabel: 'Rückgängig',
        onAction: () => undo(result.groupId),
      });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return (
    <form
      className="manual-quote"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset className="instrument-fields" disabled={busy}>
        <h3>Kurs eintragen</h3>
        <p className="vnote">Ein manueller Kurs wird beim automatischen Kursabruf beibehalten.</p>
        <Field label="Kursdatum">
          {({ id }) => (
            <TextInput
              id={id}
              type="date"
              value={date}
              max={asOf}
              required
              onChange={(event) => {
                setDate(event.target.value);
                onDirty(true);
              }}
            />
          )}
        </Field>
        <Field label={`Kurs (${currency})`}>
          {({ id }) => (
            <TextInput
              id={id}
              inputMode="decimal"
              value={price}
              money
              required
              maxLength={30}
              placeholder="0,00"
              onChange={(event) => {
                setPrice(event.target.value);
                onDirty(true);
              }}
            />
          )}
        </Field>
        {error && (
          <p className="field-error" role="alert">
            {maskMoneyText(error)}
          </p>
        )}
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? 'Kurs wird gespeichert …' : 'Kurs speichern'}
        </Button>
      </fieldset>
    </form>
  );
}
