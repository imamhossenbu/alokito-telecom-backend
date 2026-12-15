import { describe, it, expect } from "vitest";
import {
  DEFAULT_RECHARGE_RULES,
  rechargeDiscountPoisha,
  RECHARGE_MIN_BDT,
  RECHARGE_MAX_BDT,
} from "./recharge";

describe("rechargeDiscountPoisha", () => {
  it.each([
    [100, 200],
    [55, 110],
    [333, 666],
    [20, 40],
    [1000, 2000],
    [50000, 100000],
  ])("default rule: amount %i -> %i poisha off", (amount, off) => {
    expect(rechargeDiscountPoisha(amount, DEFAULT_RECHARGE_RULES)).toBe(off);
  });

  it("uses the highest matching minAmount, whatever the order of the rules", () => {
    const rules = [
      { minAmount: 1000, per100: 3 },
      { minAmount: 20, per100: 2 },
      { minAmount: 500, per100: 2.5 },
    ];
    expect(rechargeDiscountPoisha(499, rules)).toBe(998);
    expect(rechargeDiscountPoisha(500, rules)).toBe(1250);
    expect(rechargeDiscountPoisha(999, rules)).toBe(2497); // 2497.5, fraction dropped
    expect(rechargeDiscountPoisha(1000, rules)).toBe(3000);
  });

  it("gives no discount without a matching rule", () => {
    expect(rechargeDiscountPoisha(100, [])).toBe(0);
    expect(rechargeDiscountPoisha(499, [{ minAmount: 500, per100: 5 }])).toBe(0);
  });

  it("does not drift through floating point", () => {
    expect(rechargeDiscountPoisha(100, [{ minAmount: 20, per100: 2.35 }])).toBe(235);
    expect(rechargeDiscountPoisha(100, [{ minAmount: 20, per100: 1.15 }])).toBe(115);
    expect(rechargeDiscountPoisha(100, [{ minAmount: 20, per100: 4.35 }])).toBe(435);
  });

  it("exposes limits", () => {
    expect(RECHARGE_MIN_BDT).toBe(20);
    expect(RECHARGE_MAX_BDT).toBe(50000);
  });
});
