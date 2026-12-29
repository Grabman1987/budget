import { z } from 'zod';
import { counterpartyKey, looseKeyUsable } from './recurring-detection';

/** Derive a percent template from confirmed, same-direction category splits. */
export function learnAssignmentSplits(
  splits: readonly { categoryId: string; amountCents: number }[],
) {
  const total = splits.reduce((n, s) => n + BigInt(Math.abs(s.amountCents)), 0n);
  if (!total) throw new RangeError('Eine Split-Vorlage benötigt einen Betrag.');
  const rows = splits.map((s, i) => ({
    categoryId: s.categoryId,
    i,
    weightBp: Number((BigInt(Math.abs(s.amountCents)) * 10000n) / total),
    remainder: (BigInt(Math.abs(s.amountCents)) * 10000n) % total,
  }));
  const missing = 10000 - rows.reduce((n, s) => n + s.weightBp, 0);
  [...rows]
    .sort((a, b) => (a.remainder === b.remainder ? a.i - b.i : a.remainder > b.remainder ? -1 : 1))
    .slice(0, missing)
    .forEach((s) => s.weightBp++);
  if (rows.some((s) => s.weightBp < 1))
    throw new RangeError('Split-Anteile unter 0,01 % bitte in einer neuen Regel selbst festlegen.');
  return rows.map(({ categoryId, weightBp }) => ({ categoryId, weightBp }));
}

const identifier = z.string().min(1).max(100);
const money = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

/** Deliberately bounded regex dialect: no groups, backreferences or stacked repetition. */
export function safeBankRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false;
  let inClass = false,
    repetitions = 0,
    alternation = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\') {
      if (++i >= pattern.length || /[0-9kp]/i.test(pattern[i]!)) return false;
      continue;
    }
    if (c === '[') inClass = true;
    if (c === ']') inClass = false;
    if (inClass) continue;
    if (c === '|') alternation = true;
    if ('(){}'.includes(c)) return false;
    if ('*+?'.includes(c) && ++repetitions > 1) return false;
  }
  if (repetitions && (!pattern.startsWith('^') || alternation)) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

export const assignmentConditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('counterparty'), text: z.string().min(1).max(4096) }).strict(),
  z.object({ type: z.literal('payee'), payeeId: identifier }).strict(),
  z.object({ type: z.literal('contains'), text: z.string().trim().min(1).max(200) }).strict(),
  z
    .object({
      type: z.literal('regex'),
      pattern: z
        .string()
        .refine(
          safeBankRegex,
          'Ungültiges Muster: keine Gruppen; Wiederholung nur mit ^ am Anfang und ohne |.',
        ),
    })
    .strict(),
  z
    .object({ type: z.literal('amount'), minCents: money.optional(), maxCents: money.optional() })
    .strict()
    .refine(
      (v) =>
        (v.minCents !== undefined || v.maxCents !== undefined) &&
        (v.minCents === undefined || v.maxCents === undefined || v.minCents <= v.maxCents),
      'Betragsbereich prüfen.',
    ),
  z.object({ type: z.literal('account'), accountId: identifier }).strict(),
  z.object({ type: z.literal('direction'), direction: z.enum(['inflow', 'outflow']) }).strict(),
]);
export const assignmentMatchSchema = z
  .object({
    mode: z.enum(['all', 'any']),
    conditions: z.array(assignmentConditionSchema).min(1).max(12),
  })
  .strict();
export const assignmentActionsSchema = z
  .object({
    payeeId: identifier.nullable().optional(),
    categoryId: identifier.nullable().optional(),
    incomeTypeId: identifier.nullable().optional(),
    accountId: identifier.optional(),
    splits: z
      .array(
        z.object({ categoryId: identifier, weightBp: z.number().int().min(1).max(10000) }).strict(),
      )
      .min(2)
      .max(20)
      .optional(),
    memo: z.string().max(4096).optional(),
    flag: z.enum(['red', 'orange', 'yellow', 'green', 'blue', 'purple']).nullable().optional(),
    transferAccountId: identifier.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Mindestens eine Aktion wählen.')
  .refine(
    (v) => !v.incomeTypeId || (!v.splits && !v.transferAccountId),
    'Einnahmeart nicht mit Split-Vorlage oder Umbuchung kombinieren.',
  )
  .refine(
    (v) =>
      !v.splits ||
      (v.categoryId === undefined &&
        !v.transferAccountId &&
        v.splits.reduce((n, s) => n + s.weightBp, 0) === 10000),
    'Split-Anteile müssen 100 % ergeben; Kategorie und Umbuchung separat wählen.',
  )
  .refine(
    (v) => !v.transferAccountId || v.payeeId == null,
    'Umbuchungen haben ein Gegenkonto statt eines Empfängers.',
  );
export const assignmentRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    match: assignmentMatchSchema,
    actions: assignmentActionsSchema,
    enabled: z.boolean().default(true),
    automatic: z.boolean().default(false),
  })
  .strict();
export type AssignmentRuleInput = z.infer<typeof assignmentRuleSchema>;
export type AssignmentActions = z.infer<typeof assignmentActionsSchema>;
export type AssignmentMatch = z.infer<typeof assignmentMatchSchema>;
export type AssignmentCondition = z.infer<typeof assignmentConditionSchema>;
/** Both provider text fields participate in raw-text conditions without cleanup. */
export function bankAssignmentText(rawPayee: string | null, rawMemo: string): string {
  return [rawPayee, rawMemo].filter(Boolean).join('\n').slice(0, 4096);
}

export interface AssignmentRow {
  accountId: string;
  amountCents: number;
  payeeId: string | null;
  rawText: string;
  counterparty?: string;
  source?: string;
}

/**
 * `looseCounterparty` lets a counterparty condition match through the digit-stripped
 * `counterpartyKey`; only suggestion rules opt in, and never with a short or generic key.
 * Everything else (automatic rules, inbox-learn rules, other callers) matches the exact alias key.
 */
export function matchesAssignment(
  match: AssignmentMatch,
  row: AssignmentRow,
  looseCounterparty = false,
): boolean {
  const test = (condition: AssignmentCondition): boolean => {
    switch (condition.type) {
      case 'counterparty':
        if (!row.counterparty) return false;
        if (bankAliasKey(row.counterparty) === bankAliasKey(condition.text)) return true;
        if (sameStableCounterparty(row.counterparty, condition.text)) return true;
        return (
          looseCounterparty &&
          looseKeyUsable(counterpartyKey(condition.text)) &&
          counterpartyKey(row.counterparty) === counterpartyKey(condition.text)
        );
      case 'payee':
        return row.payeeId === condition.payeeId;
      case 'contains':
        return row.rawText
          .toLocaleLowerCase('de-AT')
          .includes(condition.text.toLocaleLowerCase('de-AT'));
      case 'regex':
        return (
          safeBankRegex(condition.pattern) &&
          new RegExp(condition.pattern, 'iu').test(row.rawText.slice(0, 4096))
        );
      case 'amount':
        return (
          (condition.minCents === undefined || row.amountCents >= condition.minCents) &&
          (condition.maxCents === undefined || row.amountCents <= condition.maxCents)
        );
      case 'account':
        return row.accountId === condition.accountId;
      case 'direction':
        return condition.direction === 'inflow' ? row.amountCents > 0 : row.amountCents < 0;
    }
  };
  return match.mode === 'all' ? match.conditions.every(test) : match.conditions.some(test);
}

/** Largest remainder on absolute cents; stable order resolves ties, sign is applied last. */
export function assignmentSplits(
  amountCents: number,
  template: NonNullable<AssignmentActions['splits']>,
) {
  if (!Number.isSafeInteger(amountCents) || template.reduce((n, s) => n + s.weightBp, 0) !== 10000)
    throw new RangeError('Ungültige Split-Vorlage.');
  const total = BigInt(Math.abs(amountCents));
  const rows = template.map((s, i) => ({
    ...s,
    i,
    cents: (total * BigInt(s.weightBp)) / 10000n,
    remainder: (total * BigInt(s.weightBp)) % 10000n,
  }));
  const missing = Number(total - rows.reduce((n, s) => n + s.cents, 0n));
  [...rows]
    .sort((a, b) => Number(b.remainder - a.remainder) || a.i - b.i)
    .slice(0, missing)
    .forEach((s) => s.cents++);
  return rows.map((s) => ({
    categoryId: s.categoryId,
    amountCents: Number(s.cents) * Math.sign(amountCents),
  }));
}

export const payeeCleanupSchema = z
  .object({
    useMemo: z.boolean().default(false),
    stripSepa: z.boolean().default(true),
    stripCards: z.boolean().default(true),
    stripDates: z.boolean().default(true),
    stripReferences: z.boolean().default(true),
    prefixes: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  })
  .strict();
export type PayeeCleanup = z.infer<typeof payeeCleanupSchema>;
export const DEFAULT_PAYEE_CLEANUP = payeeCleanupSchema.parse({});
export const bankAliasKey = (raw: string) =>
  raw.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('de-AT');

/**
 * Alias key without the parts that change from one line of the same merchant to the next (#1379):
 * "SPESEN: 3,44" tails, amounts, dates and times, long digit runs (card, terminal, mandate and
 * reference numbers). Merchant words stay. Idempotent; equals the alias key when nothing varies.
 */
export function stableAliasKey(raw: string): string {
  const alias = bankAliasKey(raw);
  const text = alias
    .replace(/\bspesen\b.*$/u, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[ t]\d{2}:\d{2}(?::\d{2})?)?\b/gu, ' ')
    .replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/gu, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu, ' ')
    .replace(/(?<![0-9])[-+−]?\d{1,3}(?:[. ]\d{3})*,\d{1,2}\b(?:\s*(?:eur|€))?/gu, ' ')
    .replace(/(?<![0-9])[-+−]?\d+[.,]\d{2}\b(?:\s*(?:eur|€))?/gu, ' ')
    .replace(/\d{3,}/gu, ' ')
    .replace(/[#:;,]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return text === '' ? alias : text;
}

/** Both texts name the same merchant once their variable parts are removed (never for generic text). */
export function sameStableCounterparty(a: string, b: string): boolean {
  const key = stableAliasKey(a);
  return (
    key === stableAliasKey(b) &&
    (key !== bankAliasKey(a) || key !== bankAliasKey(b)) &&
    looseKeyUsable(key)
  );
}

/** Raw bank text is retained separately. Cleanup affects only the proposed recipient label. */
export function cleanBankPayee(
  rawPayee: string | null,
  memo: string,
  options: PayeeCleanup = DEFAULT_PAYEE_CLEANUP,
): string {
  let text = (options.useMemo ? memo : rawPayee || memo).normalize('NFKC').slice(0, 4096);
  if (options.stripSepa)
    text = text.replace(/^\s*SEPA[-\s]*(?:Lastschrift|Überweisung|Gutschrift)\s*[:\-/]?\s*/iu, '');
  for (const prefix of options.prefixes)
    if (text.trimStart().toLocaleLowerCase('de-AT').startsWith(prefix.toLocaleLowerCase('de-AT')))
      text = text.trimStart().slice(prefix.length);
  if (options.stripCards)
    text = text
      .replace(/\b(?:Karte|Card|Kartennr\.?)[\s:]*[\d*xX•-]{4,30}\b/giu, ' ')
      .replace(/\b\d{4}(?:[ -]?\d{4}){3}\b/gu, ' ')
      .replace(/[*xX•]{4,}\s*\d{4}\b/gu, ' ');
  if (options.stripDates)
    text = text.replace(
      /\b(?:\d{4}-\d{2}-\d{2}|\d{2}[./]\d{2}(?:[./]\d{2,4})?)(?:\s+\d{2}:\d{2}(?::\d{2})?)?\b/gu,
      ' ',
    );
  if (options.stripReferences)
    text = text.replace(
      /\b(?:Referenz|Ref\.?|EREF|MREF|CRED|End[- ]to[- ]End|Mandat(?:sreferenz)?|Transaktions[- ]?ID)\s*[:+]?\s*[\p{L}\d/-]+/giu,
      ' ',
    );
  return text
    .replace(/\s+/gu, ' ')
    .replace(/^[\s·:/-]+|[\s·:/-]+$/gu, '')
    .trim();
}

const CARD_DATE = String.raw`\d{2}\.\d{2}\.(?:\d{4}|\d{2})?`;
/** "AT 12,30 POS 11.03.26 18:04 K1," or "BANKOMAT 11.03. 18:04": everything before the merchant. */
const CARD_LINE_HEAD = new RegExp(
  String.raw`^(?:[a-z]{2}\s+[\d.]+,\d{2}\s+(?:(?:pos|atm)\b(?:\s+${CARD_DATE})?|\S+\s+${CARD_DATE})` +
    String.raw`|(?:pos|atm|bankomat|kartenzahlung)\s+${CARD_DATE})` +
    String.raw`(?:\s+(?:um\s+)?\d{2}:\d{2}(?::\d{2})?)?(?:\s+[a-z]\d{1,2}(?=[\s,]|$))?[\s,]*`,
  'iu',
);
/** "SHOP 4711 0012 K1 11.03.UM 18:04,": card, date and time behind the merchant. */
const CARD_LINE_TAIL = new RegExp(
  String.raw`\s+[a-z]\d{1,2}\s+${CARD_DATE}\s*(?:um\s+)?\d{2}:\d{2}.*$`,
  'iu',
);

/**
 * Name to show for a payee text. Only a recognised card line is shortened to its merchant; any
 * other text, and a card line without a merchant, comes back unchanged. Display only: stored
 * payees, alias keys, rules and search keep the raw text.
 */
export function readableBankPayee(raw: string): string {
  const text = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const line = text.replace(CARD_LINE_HEAD, '').replace(CARD_LINE_TAIL, '');
  if (line === text) return raw;
  // Terminal number, postcode and city follow the merchant; a leading number is a terminal too.
  const words = line.split('//')[0]!.split(' ');
  const code = (word: string) => /^[a-z]{0,2}-?\d{3,}/iu.test(word);
  const start = code(words[0]!) && words.slice(1).some(code) ? 1 : 0;
  const end = words.findIndex((word, i) => i >= start && code(word));
  const merchant = cleanBankPayee(null, words.slice(start, end < 0 ? undefined : end).join(' '))
    .replace(/^(?:paypal|sumup|sq|zettle_?)\s*\*\s*/iu, '')
    .replace(/^[\s,;.*]+|[\s,;*]+$/gu, '');
  return /\p{L}{2,}/u.test(merchant) ? merchant : raw;
}
