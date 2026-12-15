/** Mobile recharge rules. Amounts are whole taka (BDT). */
export const RECHARGE_MIN_BDT = 20;
export const RECHARGE_MAX_BDT = 50000;

/** From `minAmount` taka upwards, the wallet pays `per100` taka less per 100 taka. */
export interface RechargeRule {
  minAmount: number;
  per100: number;
}

export const DEFAULT_RECHARGE_RULES: RechargeRule[] = [{ minAmount: RECHARGE_MIN_BDT, per100: 2 }];

/**
 * Wallet discount in integer poisha. The rule with the highest `minAmount`
 * not above the amount applies to the whole amount; no rule, no discount.
 * `per100` has at most 2 decimals, so it is scaled to an integer first.
 */
export function rechargeDiscountPoisha(amountBdt: number, rules: RechargeRule[]): number {
  let best: RechargeRule | undefined;
  for (const rule of rules) {
    if (rule.minAmount <= amountBdt && (!best || rule.minAmount > best.minAmount)) best = rule;
  }
  if (!best) return 0;
  return Math.floor((amountBdt * Math.round(best.per100 * 100)) / 100);
}
