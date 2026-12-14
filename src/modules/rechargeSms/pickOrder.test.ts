import { describe, it, expect } from "vitest";
import { pickOrderForRechargeSms } from "./rechargeSms.service";

const offer = (id: string) => ({ _id: id, offerType: "DRIVE" });
const recharge = (id: string, sendBdt: number) => ({ _id: id, offerType: "RECHARGE", rechargeAmount: sendBdt * 100 });

describe("pickOrderForRechargeSms", () => {
  it("no open order → NO_ORDER", () => {
    expect(pickOrderForRechargeSms([], [1020])).toEqual({ status: "NO_ORDER" });
  });

  it("recharge completes only when the SMS amount equals amount + bonus", () => {
    expect(pickOrderForRechargeSms([recharge("r1", 1020)], [1020])).toEqual({ order: recharge("r1", 1020) });
    expect(pickOrderForRechargeSms([recharge("r1", 1020)], [1000])).toEqual({ status: "AMOUNT_MISMATCH" });
    expect(pickOrderForRechargeSms([recharge("r1", 1020)], [])).toEqual({ status: "AMOUNT_MISMATCH" });
    expect(pickOrderForRechargeSms([recharge("r1", 1020)], [1020.5])).toEqual({ status: "AMOUNT_MISMATCH" });
  });

  it("amount picks the right one when an offer and a recharge share the number", () => {
    expect(pickOrderForRechargeSms([offer("o1"), recharge("r1", 510)], [510])).toEqual({ order: recharge("r1", 510) });
  });

  it("offer + recharge on one number with no amount match → nothing completed", () => {
    expect(pickOrderForRechargeSms([offer("o1"), recharge("r1", 510)], [299])).toEqual({ status: "AMOUNT_MISMATCH" });
  });

  it("two recharges with the same amount → MULTIPLE_ORDERS", () => {
    expect(pickOrderForRechargeSms([recharge("r1", 102), recharge("r2", 102)], [102])).toEqual({
      status: "MULTIPLE_ORDERS",
    });
  });

  it("two recharges with different amounts → the matching one", () => {
    expect(pickOrderForRechargeSms([recharge("r1", 102), recharge("r2", 204)], [204])).toEqual({
      order: recharge("r2", 204),
    });
  });

  it("offers keep phone-only matching", () => {
    expect(pickOrderForRechargeSms([offer("o1")], [])).toEqual({ order: offer("o1") });
    expect(pickOrderForRechargeSms([offer("o1"), offer("o2")], [])).toEqual({ status: "MULTIPLE_ORDERS" });
  });
});
