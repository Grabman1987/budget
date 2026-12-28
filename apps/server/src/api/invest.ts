import { benchmarkSelection, setBenchmarkSelection, BENCHMARKS } from '@budget/db';
import { fundingPlan, investableAmountAsOf, saveFundingPlan } from '@budget/db';
import { fundingPlanSchema } from '@budget/domain';
import { checkedReportPeriod, reportPeriodSchema } from './report-period';
import {
  assetExposureOfSecurityAsOf,
  replaceExposureVersion,
  applySavingsProposal,
  assetClassesInUse,
  changeSavingsPlan,
  createAssetClass,
  createSavingsPlan,
  createSecurity,
  createTrade,
  createTradeWithCashTransfer,
  MANUAL_TRADE_KEY,
  deleteAssetClass,
  deleteSavingsPlan,
  deleteSecurity,
  deleteTargetVersion,
  deleteTrade,
  endSavingsPlan,
  getAssetClass,
  getSecurity,
  getTrade,
  listAssetClasses,
  listSavingsPlans,
  listSecurities,
  listTargetVersions,
  listTrades,
  countTrades,
  type TradeFilter,
  portfolioSummary,
  portfolioBenchmark,
  setPortfolioBenchmark,
  ContributionHistoryLimitError,
  portfolioPositions,
  instrumentHistory,
  InstrumentHistoryRangeError,
  portfolioAllocation,
  depotComparison,
  allocationReport,
  costsTaxesReport,
  annualCostsReport,
  investmentPreferences,
  setInvestmentCostMethod,
  restoreSecurity,
  restoreAssetClass,
  resolvePortfolioRiskPolicy,
  assetClassesSettings,
  SECURITY_KINDS,
  savingsExecutions,
  savingsExecutionProposals,
  confirmSavingsExecution,
  savingsProposal,
  setTargets,
  targetsAsOf,
  TRADE_KINDS,
  updateAssetClass,
  updateSecurity,
  updateTrade,
  accounts,
  type AssetTargetInput,
  type Db,
  type SavingsPlanInput,
  type TradeInput,
  type TradePatch,
} from '@budget/db';
import {
  monthOf,
  nextExecutionAfter,
  parseScaledDecimal,
  parseRegionWeights,
  ValuationLimitError,
} from '@budget/domain';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { ACTOR, ApiError, defined, readBody, readQuery } from './http';
import { cents, day, month } from './schemas';

const id = z.string().min(1).max(64);
const text = z.string().max(500);
const bp = z.int().min(0).max(10_000);
// Invalid months must be a validation result, not Date#toISOString throwing an English error.
const exposureDay = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    'Bitte ein gültiges Wirksamkeitsdatum eingeben.',
  );

// ---------- securities ----------
const securityFields = {
  regionsJson: z
    .string()
    .max(10000)
    .refine((value) => parseRegionWeights(value) !== null, 'Bitte gültige Länderanteile eingeben.')
    .nullable()
    .optional(),
  name: z.string().min(1).max(120),
  kind: z.enum(SECURITY_KINDS),
  symbol: z.string().max(40).nullable(),
  /** ISO 6166: two letters, nine letters or digits, one check digit. */
  isin: z
    .string()
    .regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/, 'ISIN with 12 characters')
    .nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Currency code such as EUR'),
  terBp: bp,
  allocationIncluded: z.boolean().optional(),
  leverageFactor: z.int().min(10).max(1000),
  assetClassId: id.nullable(),
  exposureValidFrom: exposureDay.optional(),
  /** The platform (broker, crypto or P2P provider) that holds the security. */
  institutionId: id.nullable(),
  benchmark: z.string().max(120).nullable(),
  fallbackQuoteId: z.string().max(60).nullable(),
  quoteExchange: z.string().max(40).nullable(),
  /** Quote page from Portfolio Performance: `https://www.ariva.de/...` or `https://cryptocalc.cc/...`. */
  quoteUrl: z
    .url({ protocol: /^https$/ })
    .max(500)
    .nullable(),
  /** CoinGecko coin id such as `bitcoin`: a crypto security without one only gets the cryptocalc fallback. */
  coingeckoId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9\-_.]{0,80}$/)
    .nullable(),
  pricesEnabled: z.boolean(),
  quoteAdjusted: z.boolean(),
};
const securityCreate = z.object({
  ...securityFields,
  symbol: securityFields.symbol.optional(),
  isin: securityFields.isin.optional(),
  currency: securityFields.currency.default('EUR'),
  terBp: securityFields.terBp.default(0),
  leverageFactor: securityFields.leverageFactor.default(10),
  assetClassId: securityFields.assetClassId.optional(),
  institutionId: securityFields.institutionId.optional(),
  benchmark: securityFields.benchmark.optional(),
  fallbackQuoteId: securityFields.fallbackQuoteId.optional(),
  quoteExchange: securityFields.quoteExchange.optional(),
  quoteUrl: securityFields.quoteUrl.optional(),
  coingeckoId: securityFields.coingeckoId.optional(),
  pricesEnabled: securityFields.pricesEnabled.optional(),
  quoteAdjusted: securityFields.quoteAdjusted.optional(),
});
const securityPatch = z
  .object(securityFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const deletedQuery = z.object({ deleted: z.enum(['1', 'true']).optional() });

export function securityRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });
  const found = (securityId: string) => {
    const row = getSecurity(db, securityId);
    if (!row) throw new ApiError(404, 'not_found', `Security ${securityId} not found`);
    return row;
  };

  app.get('/', (c) => {
    const { deleted } = readQuery(c, deletedQuery);
    return c.json({ securities: listSecurities(db, { includeDeleted: deleted !== undefined }) });
  });
  app.post('/', async (c) => {
    const body = await readBody(c, securityCreate);
    const ctx = audit();
    const row = createSecurity(
      db,
      defined({ ...body, exposureValidFrom: body.exposureValidFrom ?? today() }),
      ctx,
    );
    return c.json({ security: row, groupId: ctx.groupId }, 201);
  });
  app.get('/:id/history', (c) => {
    const securityId = c.req.param('id');
    const { from, to } = readQuery(
      c,
      z.strictObject({ from: exposureDay.optional(), to: exposureDay }),
    );
    if (to > today() || (from !== undefined && from > to))
      throw new ApiError(
        400,
        'invalid_history_window',
        'Bitte einen vergangenen Zeitraum in aufsteigender Reihenfolge wählen.',
      );
    try {
      return c.json({
        history: db.transaction((tx) => instrumentHistory(tx, securityId, defined({ from, to }))),
      });
    } catch (error) {
      if (error instanceof InstrumentHistoryRangeError)
        throw new ApiError(400, 'history_window_limit', error.message);
      throw error;
    }
  });
  app.get('/:id/exposures', (c) => {
    const securityId = c.req.param('id');
    if (!getSecurity(db, securityId))
      throw new ApiError(404, 'not_found', 'Das Wertpapier ist nicht verfügbar.');
    const query = z.object({ asOf: exposureDay.optional() }).safeParse(c.req.query());
    if (!query.success)
      throw new ApiError(400, 'invalid_exposure', 'Bitte ein gültiges Bewertungsdatum eingeben.');
    const { asOf } = query.data;
    return c.json({ exposure: assetExposureOfSecurityAsOf(db, securityId, asOf ?? today()) });
  });
  app.put('/:id/exposures', async (c) => {
    const schema = z.strictObject({
      validFrom: exposureDay.optional(),
      complete: z.boolean(),
      source: z.string().trim().min(1).max(120),
      weights: z
        .array(z.strictObject({ assetClassId: id, weightBp: z.int().min(1).max(10000) }))
        .max(50),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      console.warn({ event: 'exposure_write_rejected', reason: 'validation' });
      throw new ApiError(
        400,
        'invalid_exposure',
        'Bitte Datum, Vollständigkeit, Quelle und Klassengewichte prüfen.',
      );
    }
    const ctx = audit();
    let exposure;
    try {
      exposure = replaceExposureVersion(
        db,
        c.req.param('id'),
        { ...parsed.data, validFrom: parsed.data.validFrom ?? today() },
        ctx,
      );
    } catch (error) {
      console.warn({ event: 'exposure_write_rejected', reason: 'invariant' });
      throw error;
    }
    return c.json({ exposure, groupId: ctx.groupId });
  });
  app.get('/:id', (c) => c.json({ security: found(c.req.param('id')) }));
  app.patch('/:id', async (c) => {
    const body = await readBody(c, securityPatch);
    const ctx = audit();
    const row = updateSecurity(
      db,
      c.req.param('id'),
      defined({ ...body, exposureValidFrom: body.exposureValidFrom ?? today() }),
      ctx,
    );
    return c.json({ security: row, groupId: ctx.groupId });
  });
  app.delete('/:id', (c) => {
    const ctx = audit();
    deleteSecurity(db, c.req.param('id'), ctx);
    return c.json({ groupId: ctx.groupId });
  });
  app.post('/:id/restore', (c) => {
    const ctx = audit();
    return c.json({ security: restoreSecurity(db, c.req.param('id'), ctx), groupId: ctx.groupId });
  });
  return app;
}

// ---------- asset classes ----------
const classCreate = z.object({
  parentId: id.nullable().optional(),
  isGroup: z.boolean().optional(),
  name: z
    .string()
    .trim()
    .min(1, 'Bitte einen Namen eingeben.')
    .max(80, 'Höchstens 80 Zeichen sind möglich.'),
  sortOrder: z.int().min(0).max(100000).optional(),
});
const classPatch = classCreate
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Bitte eine Änderung eingeben.');
const targetRows = z
  .array(
    z.object({
      assetClassId: id,
      targetShareBp: bp,
      bandBp: bp.optional(),
      bandMode: z.enum(['standard', 'custom']).optional(),
    }),
  )
  .min(1)
  .max(50);
const targetsBody = z.object({
  validFrom: exposureDay,
  targets: targetRows,
  label: z.string().trim().max(80).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  tiers: z
    .array(
      z.object({
        upToCents: z.int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
        targets: targetRows,
        label: z.string().trim().max(80).optional(),
        condition: z.string().trim().max(240).optional(),
      }),
    )
    .max(10)
    .optional(),
  archiveClassId: id.optional(),
  allocationAccounts: z
    .array(
      z.object({
        id,
        included: z.boolean(),
        cashClassId: id.nullable(),
        expectedScope: z.enum(['default', 'included', 'excluded']),
        expectedCashClassId: id.nullable(),
      }),
    )
    .max(500)
    .optional(),
});

export function assetClassRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });

  app.get('/', (c) => {
    const { deleted } = readQuery(c, deletedQuery);
    const policy = resolvePortfolioRiskPolicy(db, today());
    const current = new Map(
      targetsAsOf(db, today(), true, policy.investmentCents, policy.tierIndex).map((t) => [
        t.assetClassId,
        t,
      ]),
    );
    const inUse = assetClassesInUse(db);
    return c.json({
      assetClasses: listAssetClasses(db, { includeDeleted: deleted !== undefined }).map((cls) => ({
        ...cls,
        target: current.get(cls.id) ?? null,
        inUse: inUse.has(cls.id),
      })),
    });
  });
  app.post('/', async (c) => {
    const parsed = classCreate.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      console.warn({ event: 'asset_class_write_rejected', reason: 'validation' });
      throw new ApiError(
        400,
        'invalid_class',
        'Bitte einen Namen mit 1 bis 80 Zeichen und eine gültige Sortierposition eingeben.',
      );
    }
    const body = parsed.data;
    const ctx = audit();
    const row = createAssetClass(db, defined(body), ctx);
    return c.json({ assetClass: row, groupId: ctx.groupId }, 201);
  });

  // Fixed paths before `/:id`.
  app.get('/settings', (c) => c.json(assetClassesSettings(db, today())));
  app.get('/targets', (c) => c.json({ versions: listTargetVersions(db) }));
  app.put('/targets', async (c) => {
    const parsed = targetsBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      console.warn({ event: 'target_write_rejected', reason: 'validation' });
      throw new ApiError(
        400,
        'invalid_targets',
        'Bitte Wirksamkeitsdatum, Sollquoten, Stufengrenzen und Bänder prüfen.',
      );
    }
    const { validFrom, targets, ...metadata } = parsed.data;
    const ctx = audit();
    let version;
    try {
      version = setTargets(
        db,
        validFrom,
        targets.map((t) => defined<AssetTargetInput>(t)),
        ctx,
        defined({ ...metadata, completeSnapshot: true, asOf: today() }),
      );
    } catch (error) {
      console.warn({ event: 'target_write_rejected', reason: 'invariant' });
      throw error;
    }
    return c.json({ version, groupId: ctx.groupId });
  });
  app.delete('/targets/:validFrom', (c) => {
    const validFrom = day.parse(c.req.param('validFrom'));
    if (!listTargetVersions(db).some((v) => v.validFrom === validFrom))
      throw new ApiError(404, 'not_found', 'Die Sollversion ist nicht verfügbar.');
    const ctx = audit();
    deleteTargetVersion(db, validFrom, ctx);
    return c.json({ groupId: ctx.groupId });
  });

  app.patch('/:id', async (c) => {
    const parsed = classPatch.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      console.warn({ event: 'asset_class_write_rejected', reason: 'validation' });
      throw new ApiError(
        400,
        'invalid_class',
        'Bitte einen Namen mit 1 bis 80 Zeichen und eine gültige Sortierposition eingeben.',
      );
    }
    const body = parsed.data;
    const ctx = audit();
    const row = updateAssetClass(db, c.req.param('id'), defined(body), ctx);
    return c.json({ assetClass: row, groupId: ctx.groupId });
  });
  app.delete('/:id', (c) => {
    if (!getAssetClass(db, c.req.param('id')))
      throw new ApiError(404, 'not_found', 'Die Anlageklasse ist nicht verfügbar.');
    const ctx = audit();
    try {
      deleteAssetClass(db, c.req.param('id'), ctx, today());
    } catch (error) {
      console.warn({ event: 'asset_class_archive_blocked', reason: 'dependency' });
      throw error;
    }
    return c.json({ groupId: ctx.groupId });
  });
  app.post('/:id/restore', (c) => {
    const ctx = audit();
    return c.json({
      assetClass: restoreAssetClass(db, c.req.param('id'), ctx),
      groupId: ctx.groupId,
    });
  });
  return app;
}

// ---------- trades ----------
/** Units as the signed integer (1e-8) or as decimal text with an optional sign (`-2.5`). */
const unitsFields = {
  unitsE8: z.int().optional(),
  units: z
    .string()
    .regex(/^-?\d+(\.\d{1,8})?$/, 'Units with at most 8 decimals')
    .optional(),
};
const oneUnits = (v: { unitsE8?: number | undefined; units?: string | undefined }) =>
  v.unitsE8 === undefined || v.units === undefined;
const unitsOf = (v: { unitsE8?: number | undefined; units?: string | undefined }) =>
  v.units !== undefined ? parseScaledDecimal(v.units, 8) : v.unitsE8;

const tradeCreate = z
  .object({
    securityId: id,
    accountId: id,
    date: day,
    kind: z.enum(TRADE_KINDS),
    ...unitsFields,
    amountCents: cents.min(0),
    feeCents: cents.min(0).optional(),
    taxCents: cents.min(0).optional(),
    importKey: z.string().min(1).max(200).nullable().optional(),
    /** Verrechnungskonto: the trade is written together with its counter booking (#1099). */
    settlementAccountId: id.nullable().optional(),
    note: text.nullable().optional(),
  })
  .refine(oneUnits, 'Give either unitsE8 or units');
const tradePatch = z
  .object({
    securityId: id,
    date: day,
    kind: z.enum(TRADE_KINDS),
    ...unitsFields,
    amountCents: cents.min(0),
    feeCents: cents.min(0),
    taxCents: cents.min(0),
    note: text.nullable(),
  })
  .partial()
  .refine(oneUnits, 'Give either unitsE8 or units')
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const tradeQuery = z.object({
  account: id.optional(),
  security: id.optional(),
  from: day.optional(),
  to: day.optional(),
  /** Optional paging; without `limit` the whole list is returned, as before. */
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** A counter booking needs a key that ties it to its trade; by hand there is no reference. */
const counterKey = (
  importKey: string | null | undefined,
  settlementAccountId: string | null | undefined,
) => importKey ?? (settlementAccountId ? `${MANUAL_TRADE_KEY}${randomUUID()}` : importKey);

export function tradeRoutes(db: Db): Hono {
  const app = new Hono();
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });

  app.get('/', (c) => {
    const { account, security, from, to, limit, offset } = readQuery(c, tradeQuery);
    const filter = defined<TradeFilter>({ accountId: account, securityId: security, from, to });
    if (limit === undefined) return c.json({ trades: listTrades(db, filter) });
    const start = offset ?? 0;
    const trades = listTrades(db, { ...filter, limit, offset: start });
    const total = countTrades(db, filter);
    return c.json({
      trades,
      total,
      limit,
      offset: start,
      next: start + trades.length < total ? start + trades.length : null,
    });
  });
  app.get('/:id', (c) => c.json({ trade: getTrade(db, c.req.param('id')) }));

  app.post('/', async (c) => {
    const { units, unitsE8, settlementAccountId, ...rest } = await readBody(c, tradeCreate);
    const account = accounts.get(db, rest.accountId);
    if (account?.closedAt)
      throw new ApiError(409, 'account_closed', 'The account is closed; reopen it first');
    const ctx = audit();
    const input = defined<TradeInput>({
      ...rest,
      importKey: counterKey(rest.importKey, settlementAccountId),
      unitsE8: unitsOf({ units, unitsE8 }),
    });
    const result = settlementAccountId
      ? createTradeWithCashTransfer(db, input, settlementAccountId, ctx)
      : createTrade(db, input, ctx);
    return c.json({ ...result, groupId: ctx.groupId }, result.duplicate ? 200 : 201);
  });
  app.patch('/:id', async (c) => {
    const { units, unitsE8, ...rest } = await readBody(c, tradePatch);
    const ctx = audit();
    const result = updateTrade(
      db,
      c.req.param('id'),
      defined<TradePatch>({ ...rest, unitsE8: unitsOf({ units, unitsE8 }) }),
      ctx,
    );
    return c.json({ ...result, groupId: ctx.groupId });
  });
  app.delete('/:id', (c) => {
    const ctx = audit();
    deleteTrade(db, c.req.param('id'), ctx);
    return c.json({ groupId: ctx.groupId });
  });
  return app;
}

// ---------- savings plans ----------
const planCadence = z.enum(['monthly', 'days', 'weeks']);
/** Execution days of the month for `days`: ascending, unique, 1-31. */
const daysOfMonth = z
  .array(z.int().min(1).max(31))
  .min(1)
  .max(31)
  .refine((d) => d.every((x, i) => i === 0 || x > d[i - 1]!), 'Days must be ascending and unique');
const intervalWeeks = z.int().min(1).max(4);
const planCreate = z
  .object({
    securityId: id,
    accountId: id,
    sourceAccountId: id.nullable().optional(),
    amountCents: z.int().positive(),
    cadence: planCadence.optional(),
    dayOfMonth: z.int().min(1).max(31).optional(),
    daysOfMonth: daysOfMonth.optional(),
    intervalWeeks: intervalWeeks.optional(),
    validFrom: day.optional(),
    note: text.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    const cadence = v.cadence ?? 'monthly';
    const need: [boolean, string][] = [
      [cadence === 'monthly', 'dayOfMonth'],
      [cadence === 'days', 'daysOfMonth'],
      [cadence === 'weeks', 'intervalWeeks'],
    ];
    for (const [required, key] of need) {
      const present = v[key as 'dayOfMonth' | 'daysOfMonth' | 'intervalWeeks'] !== undefined;
      if (required && !present)
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required for ${cadence}` });
      // Monthly keeps the old body shape; the other rhythms reject fields of another rhythm.
      if (!required && present && key !== 'dayOfMonth')
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} does not apply to ${cadence}`,
        });
    }
  });
const planPatch = z
  .object({
    amountCents: z.int().positive(),
    cadence: planCadence,
    dayOfMonth: z.int().min(1).max(31),
    daysOfMonth,
    intervalWeeks,
    sourceAccountId: id.nullable(),
    note: text.nullable(),
    /** First day the change applies; default the next execution day. */
    from: day,
  })
  .partial()
  .refine((v) => Object.keys(v).filter((k) => k !== 'from').length > 0, 'Nothing to change');
const stepSchema = z.int().min(1).max(1_000_000);
const proposalQuery = z.object({ step: z.coerce.number().pipe(stepSchema).optional() });
const applyBody = z.object({ stepCents: stepSchema.optional() });
const planEnd = z.object({ to: day.optional() });
const planListQuery = z.object({ ended: z.enum(['1', 'true']).optional() });
const executionsQuery = z.object({ month: month.optional() });

export function savingsPlanRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });

  app.get('/', (c) => {
    const { ended } = readQuery(c, planListQuery);
    return c.json({ plans: listSavingsPlans(db, { includeEnded: ended !== undefined }) });
  });
  app.post('/', async (c) => {
    const body = await readBody(c, planCreate);
    const ctx = audit();
    const plan = createSavingsPlan(
      db,
      defined<SavingsPlanInput>({ ...body, validFrom: body.validFrom ?? today() }),
      ctx,
    );
    return c.json({ plan, groupId: ctx.groupId }, 201);
  });

  // Fixed paths before `/:id`.
  app.get('/executions', (c) => {
    const { month: m } = readQuery(c, executionsQuery);
    const now = today();
    const target = m ?? monthOf(now);
    return c.json({ month: target, executions: savingsExecutions(db, target, now) });
  });
  app.get('/execution-proposals', (c) =>
    c.json({ proposals: savingsExecutionProposals(db, today()) }),
  );
  app.post('/:id/confirm-execution', async (c) => {
    const body = await readBody(
      c,
      z.strictObject({
        month,
        date: day,
        plannedDate: day,
        plannedAmountCents: z.int().positive(),
        plannedCurrency: z.string().regex(/^[A-Z]{3}$/),
        unitsE8: z.int().positive(),
        amountCents: z.int().positive(),
        feeCents: z.int().min(0),
        importKey: z.string().min(1).max(200).nullable().optional(),
        settlementAccountId: id.nullable().optional(),
        note: text.nullable(),
      }),
    );
    const ctx = audit();
    return c.json(
      confirmSavingsExecution(
        db,
        id.parse(c.req.param('id')),
        body.month,
        today(),
        { ...body, importKey: counterKey(body.importKey, body.settlementAccountId) },
        ctx,
      ),
      201,
    );
  });
  app.get('/proposal', (c) => {
    const { step } = readQuery(c, proposalQuery);
    const { basis, ...proposal } = savingsProposal(db, today(), defined({ stepCents: step }));
    return c.json({ proposal, basis });
  });
  app.post('/apply', async (c) => {
    // The body is optional: an empty one applies the proposal with the default step.
    const raw = await c.req.text();
    const { stepCents } = applyBody.parse(raw.trim() ? JSON.parse(raw) : {});
    const ctx = audit();
    return c.json(applySavingsProposal(db, today(), ctx, defined({ stepCents })));
  });

  app.patch('/:id', async (c) => {
    const { from, ...change } = await readBody(c, planPatch);
    const plan = listSavingsPlans(db).find((p) => p.id === c.req.param('id'));
    if (!plan) throw new ApiError(404, 'not_found', 'Open savings plan not found');
    const start =
      from ??
      nextExecutionAfter(
        {
          ...plan,
          cadence: change.cadence ?? plan.cadence,
          dayOfMonth: change.dayOfMonth ?? plan.dayOfMonth,
          daysOfMonth: change.daysOfMonth ? change.daysOfMonth.join(',') : plan.daysOfMonth,
          intervalWeeks: change.intervalWeeks ?? plan.intervalWeeks,
        },
        today(),
      );
    const ctx = audit();
    const row = changeSavingsPlan(db, plan.id, defined(change), start, ctx);
    return c.json({ plan: row, groupId: ctx.groupId });
  });
  app.post('/:id/end', async (c) => {
    const { to } = await readBody(c, planEnd);
    const ctx = audit();
    return c.json({
      plan: endSavingsPlan(db, c.req.param('id'), to ?? today(), ctx),
      groupId: ctx.groupId,
    });
  });
  app.delete('/:id', (c) => {
    const ctx = audit();
    deleteSavingsPlan(db, c.req.param('id'), ctx);
    return c.json({ groupId: ctx.groupId });
  });
  return app;
}

// ---------- portfolio ----------
const portfolioQuery = z
  .object({
    period: reportPeriodSchema.default('1J'),
    view: z.enum(['securities', 'depot']).default('securities'),
    benchmark: id.optional(),
    /** Depot view: comma-separated reference account ids (default: the investment accounts). */
    reference: z.string().max(2000).optional(),
    /** Opt-in monthly/yearly series for report 4.3, derived from the portfolio summary read. */
    history: z.enum(['contributions', 'performance']).optional(),
    provenance: z.literal('valuation-v1').optional(),
  })
  .refine(
    (query) =>
      query.provenance === undefined ||
      (query.view === 'securities' && query.history === 'performance'),
    {
      path: ['provenance'],
      message: 'Valuation provenance requires securities performance history',
    },
  );

const depotsQuery = z.object({
  period: reportPeriodSchema.default('1J'),
});

export function portfolioRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  app.get('/positions', (c) => {
    const { asOf } = readQuery(c, z.object({ asOf: exposureDay.optional() }));
    if (asOf !== undefined && asOf > today())
      throw new ApiError(400, 'invalid', 'Der Stichtag darf nicht in der Zukunft liegen.');
    return c.json(portfolioPositions(db, asOf ?? today()));
  });
  app.get('/benchmarks', (c) => c.json(benchmarkSelection(db)));
  app.patch('/benchmarks', async (c) => {
    const { ids } = await readBody(
      c,
      z.strictObject({
        ids: z
          .array(z.enum(BENCHMARKS.map((b) => b.id)))
          .max(4)
          .refine((ids) => new Set(ids).size === ids.length),
      }),
    );
    const ctx = { actor: ACTOR, groupId: randomUUID() };
    return c.json({ ...setBenchmarkSelection(db, ids, ctx), groupId: ctx.groupId });
  });
  app.get('/benchmark', (c) => c.json(portfolioBenchmark(db)));
  app.patch('/benchmark', async (c) => {
    const { securityId } = await readBody(c, z.strictObject({ securityId: id.nullable() }));
    if (securityId !== null && !getSecurity(db, securityId))
      throw new ApiError(400, 'invalid_benchmark', 'Bitte ein vorhandenes Wertpapier wählen.');
    const ctx = { actor: ACTOR, groupId: randomUUID() };
    return c.json({ ...setPortfolioBenchmark(db, securityId, ctx), groupId: ctx.groupId });
  });
  app.get('/allocation', (c) => c.json(portfolioAllocation(db, today())));
  // Report 4.1: depots side by side for the selected period.
  app.get('/depots', (c) => {
    const { period: rawPeriod } = readQuery(c, depotsQuery);
    const period = checkedReportPeriod(rawPeriod, today());
    return c.json({ depots: depotComparison(db, { today: today(), period }) });
  });
  // Daily value, paid-in capital and return of one depot, with its window figures, for its account page.
  app.get('/depots/:id/history', (c) => {
    const { period: rawPeriod } = readQuery(c, depotsQuery);
    const period = checkedReportPeriod(rawPeriod, today());
    const accountId = c.req.param('id');
    const { history, depots } = depotComparison(db, {
      today: today(),
      period,
      historyFor: accountId,
    });
    return c.json({
      history: history ?? [],
      performance: depots.find((depot) => depot.accountId === accountId)?.performance ?? null,
    });
  });
  // Report 4.2: allocation by class/product and region/product, Soll/Ist over time.
  app.get('/allocation-report', (c) =>
    c.json({ allocation: allocationReport(db, { today: today() }) }),
  );
  // Report 4.5: costs, broker taxes and income of the last 12 months, illustrative latent tax.
  app.get('/annual-costs', (c) => c.json({ years: annualCostsReport(db, today()) }));
  app.get('/costs-taxes', (c) => c.json({ costs: costsTaxesReport(db, { today: today() }) }));
  app.get('/preferences', (c) => c.json(investmentPreferences(db)));
  app.get('/funding-plan', (c) =>
    c.json({ ...fundingPlan(db), investable: investableAmountAsOf(db, today()) }),
  );
  app.put('/funding-plan', async (c) => {
    const input = await readBody(
      c,
      z.strictObject({ revision: z.string().min(1).max(64), plan: fundingPlanSchema }),
    );
    return c.json(
      saveFundingPlan(db, input.revision, input.plan, { actor: ACTOR, groupId: randomUUID() }),
    );
  });
  app.patch('/preferences', async (c) => {
    const { costMethod } = await readBody(
      c,
      z.strictObject({ costMethod: z.enum(['average', 'fifo']) }),
    );
    const ctx = { actor: ACTOR, groupId: randomUUID() };
    return c.json({ ...setInvestmentCostMethod(db, costMethod, ctx), groupId: ctx.groupId });
  });
  app.get('/', (c) => {
    const {
      period: rawPeriod,
      view,
      benchmark,
      reference,
      history,
      provenance,
    } = readQuery(c, portfolioQuery);
    const period = checkedReportPeriod(rawPeriod, today());
    const refs = reference?.split(',').filter(Boolean);
    try {
      return c.json({
        portfolio: portfolioSummary(
          db,
          defined({
            today: today(),
            period,
            view,
            benchmarkSecurityId: benchmark,
            referenceAccounts: refs && refs.length > 0 ? refs : undefined,
            includeContributionHistory: history === 'contributions' && view === 'securities',
            includePerformanceHistory: history === 'performance' && view === 'securities',
            valuationProvenance: provenance,
          }),
        ),
      });
    } catch (error) {
      if (error instanceof ContributionHistoryLimitError || error instanceof ValuationLimitError)
        throw new ApiError(
          422,
          'calculation_limit',
          'Die Wertpapierhistorie ist für diesen Zeitraum zu groß, um Centbeträge exakt darzustellen.',
        );
      throw error;
    }
  });
  return app;
}
