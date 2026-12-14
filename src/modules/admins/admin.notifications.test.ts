import { describe, it, expect } from "vitest";
import { pendingOrderMessage } from "./admin.service";

describe("pendingOrderMessage", () => {
  it("describes a recharge with the amount to send", () => {
    expect(
      pendingOrderMessage({
        offerType: "RECHARGE",
        userId: { name: "Rahim" },
        userPhone: "01712345678",
        rechargeAmount: 102000,
        price: 100000,
      })
    ).toBe("Rahim রিচার্জ চেয়েছেন 01712345678 নম্বরে ৳1020");
  });

  it("keeps the offer message unchanged", () => {
    expect(
      pendingOrderMessage({ offerType: "DRIVE", userId: { name: "Karim" }, offerName: "10GB", price: 29900 })
    ).toBe("Karim requested 10GB for ৳299");
  });
});
