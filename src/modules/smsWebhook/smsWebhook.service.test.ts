import { describe, it, expect, vi, beforeEach } from "vitest";
import { smsWebhookService } from "./smsWebhook.service";
import { rechargeSmsService } from "../rechargeSms/rechargeSms.service";
import { normalizeSms } from "../../sms/normalizer/normalizer";

vi.mock("../rechargeSms/rechargeSms.service", () => ({ rechargeSmsService: { handleSms: vi.fn() } }));
vi.mock("../../sms/normalizer/normalizer", () => ({ normalizeSms: vi.fn() }));
vi.mock("../paymentDevices/smsEvent.model", () => ({
  PaymentSmsEventModel: { findOne: vi.fn(), create: vi.fn() },
  SmsEventVerificationStatus: { UNUSED: "UNUSED", MATCHED: "MATCHED" },
}));
vi.mock("../topups/topup.service", () => ({ topUpService: {} }));
vi.mock("../systemSettings/systemSettings.service", () => ({ systemSettingsService: { getSettings: vi.fn() } }));
vi.mock("../admins/admin.model", () => ({ AdminModel: {} }));

const RECHARGE = "Recharge of Tk 100 to 01712345678 is successful";

describe("smsWebhookService.ingestSmsContent — recharge SMS", () => {
  beforeEach(() => vi.clearAllMocks());

  it("hands a recharge SMS to the recharge matcher instead of the payment parser", async () => {
    vi.mocked(rechargeSmsService.handleSms).mockResolvedValue({ isRechargeSms: true, matched: true, orderId: "o1" });

    const r: any = await smsWebhookService.ingestSmsContent(RECHARGE, "GP");

    expect(rechargeSmsService.handleSms).toHaveBeenCalledWith(RECHARGE, "GP");
    expect(normalizeSms).not.toHaveBeenCalled();
    expect(r).toMatchObject({ success: true, isRechargeSms: true, matched: true, orderId: "o1" });
  });

  it("keeps parsing payment SMS as before", async () => {
    vi.mocked(rechargeSmsService.handleSms).mockResolvedValue({ isRechargeSms: false });
    vi.mocked(normalizeSms).mockImplementation(() => {
      throw new Error("No suitable SMS parser");
    });

    await expect(smsWebhookService.ingestSmsContent("hello", "bKash")).rejects.toThrow("No suitable SMS parser");
    expect(normalizeSms).toHaveBeenCalled();
  });
});
