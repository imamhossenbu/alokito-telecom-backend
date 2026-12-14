/** Mobile recharge rules. Amounts are whole taka (BDT). */
export const RECHARGE_MIN_BDT = 20;
export const RECHARGE_MAX_BDT = 50000;

/** Bonus of 20 ৳ per 1000 ৳, rounded down so it is always a whole taka. */
export function calcRechargeBonus(amountBdt: number): number {
  return Math.floor((amountBdt * 20) / 1000);
}
