/** Why the provider shows another quantity than the app (depot check by quantity, F24). */
export const UNITS_REASON_LABEL = {
  fee: 'Gebühr in Stück',
  reward: 'Staking oder Bonus',
  other: 'Sonstiges',
} as const;
export type UnitsReason = keyof typeof UNITS_REASON_LABEL;
export const UNITS_REASONS = Object.keys(UNITS_REASON_LABEL) as [UnitsReason, ...UnitsReason[]];

/** Reasons that fit `provider - app`: a fee only lowers the quantity, a reward only raises it. */
export const unitsReasonsFor = (differenceE8: number): UnitsReason[] =>
  differenceE8 === 0 ? [] : [differenceE8 < 0 ? 'fee' : 'reward', 'other'];
