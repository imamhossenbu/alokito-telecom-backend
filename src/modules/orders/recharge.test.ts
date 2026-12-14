import { describe, it, expect } from "vitest";
import { calcRechargeBonus, RECHARGE_MIN_BDT, RECHARGE_MAX_BDT } from "./recharge";

describe("calcRechargeBonus", () => {
  it.each([
    [1000, 20],
    [500, 10],
    [750, 15],
    [333, 6],
    [49, 0],
    [50000, 1000],
  ])("amount %i -> bonus %i", (amount, bonus) => {
    const result = calcRechargeBonus(amount);
    expect(result).toBe(bonus);
    expect(Number.isInteger(result)).toBe(true);
  });

  it("exposes limits", () => {
    expect(RECHARGE_MIN_BDT).toBe(20);
    expect(RECHARGE_MAX_BDT).toBe(50000);
  });
});
