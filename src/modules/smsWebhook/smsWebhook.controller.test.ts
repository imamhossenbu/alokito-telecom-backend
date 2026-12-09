import { describe, it, expect, vi, beforeEach } from "vitest";
import { smsWebhookController } from "./smsWebhook.controller";
import { smsWebhookService } from "./smsWebhook.service";
import { systemSettingsService } from "../systemSettings/systemSettings.service";

vi.mock("./smsWebhook.service", () => ({ smsWebhookService: { ingestSmsContent: vi.fn() } }));
vi.mock("../systemSettings/systemSettings.service", () => ({ systemSettingsService: { getSettings: vi.fn() } }));

const KEY = "secret-key-123";

function makeRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

function makeReq(headers: Record<string, string> = {}, query: Record<string, string> = {}) {
  return { headers, query, body: { content: "Recharge of Tk 100 to 01712345678 is successful", from: "GP" } } as any;
}

describe("smsWebhookController.handleForwarderWebhook — API key", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(systemSettingsService.getSettings).mockResolvedValue({ smsIntegration: { forwarderApiKey: KEY } } as any);
    vi.mocked(smsWebhookService.ingestSmsContent).mockResolvedValue({ success: true, message: "ok" } as any);
  });

  it("rejects a request with no API key", async () => {
    const res = makeRes();
    await smsWebhookController.handleForwarderWebhook(makeReq(), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(smsWebhookService.ingestSmsContent).not.toHaveBeenCalled();
  });

  it("rejects a request with the wrong API key", async () => {
    const res = makeRes();
    await smsWebhookController.handleForwarderWebhook(makeReq({ "x-api-key": "wrong" }), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(smsWebhookService.ingestSmsContent).not.toHaveBeenCalled();
  });

  it("rejects every request when no API key is configured on the server", async () => {
    vi.mocked(systemSettingsService.getSettings).mockResolvedValue({ smsIntegration: { forwarderApiKey: "" } } as any);
    const res = makeRes();
    await smsWebhookController.handleForwarderWebhook(makeReq({ "x-api-key": "" }), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(smsWebhookService.ingestSmsContent).not.toHaveBeenCalled();
  });

  it("accepts the right key in x-api-key", async () => {
    const res = makeRes();
    await smsWebhookController.handleForwarderWebhook(makeReq({ "x-api-key": KEY }), res);
    expect(smsWebhookService.ingestSmsContent).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("accepts the right key as a Bearer token or ?apiKey=", async () => {
    await smsWebhookController.handleForwarderWebhook(makeReq({ authorization: `Bearer ${KEY}` }), makeRes());
    await smsWebhookController.handleForwarderWebhook(makeReq({}, { apiKey: KEY }), makeRes());
    expect(smsWebhookService.ingestSmsContent).toHaveBeenCalledTimes(2);
  });
});
