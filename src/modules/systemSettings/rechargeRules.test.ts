import { describe, it, expect, vi, beforeEach } from "vitest";
import { rechargeRulesService } from "./rechargeRules.service";
import { systemSettingsService } from "./systemSettings.service";
import { SystemSettingsModel } from "./systemSettings.model";

vi.mock("../auditLogs/auditLog.service", () => ({ auditLogService: { log: vi.fn() } }));

const ADMIN = "507f1f77bcf86cd799439012";
let doc: any;

function load(raw: Record<string, unknown>) {
  doc = SystemSettingsModel.hydrate({ _id: "507f1f77bcf86cd799439011", ...raw });
  doc.save = vi.fn().mockResolvedValue(doc);
  vi.spyOn(systemSettingsService, "getSettings").mockImplementation(async () => doc);
}

describe("rechargeRulesService", () => {
  beforeEach(() => load({}));

  it("settings saved before this feature get the 2 per 100 default", async () => {
    expect(await rechargeRulesService.list()).toEqual([{ minAmount: 20, per100: 2 }]);
  });

  it("adds a rule and returns rules sorted by minAmount", async () => {
    await rechargeRulesService.add({ minAmount: 1000, per100: 3 }, ADMIN);
    const rules = await rechargeRulesService.add({ minAmount: 500, per100: 2.5 }, ADMIN);
    expect(rules).toEqual([
      { minAmount: 20, per100: 2 },
      { minAmount: 500, per100: 2.5 },
      { minAmount: 1000, per100: 3 },
    ]);
    expect(doc.save).toHaveBeenCalledTimes(2);
  });

  it("rejects a duplicate minAmount on add and on edit", async () => {
    await expect(rechargeRulesService.add({ minAmount: 20, per100: 5 }, ADMIN)).rejects.toMatchObject({ statusCode: 409 });
    await rechargeRulesService.add({ minAmount: 500, per100: 3 }, ADMIN);
    await expect(
      rechargeRulesService.update(500, { minAmount: 20, per100: 3 }, ADMIN)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("edits a rule, including its minAmount", async () => {
    expect(await rechargeRulesService.update(20, { minAmount: 50, per100: 1.5 }, ADMIN)).toEqual([
      { minAmount: 50, per100: 1.5 },
    ]);
  });

  it("deleting the last rule leaves none, and the default does not return on reload", async () => {
    expect(await rechargeRulesService.remove(20, ADMIN)).toEqual([]);
    load({ rechargeRules: [] });
    expect(await rechargeRulesService.list()).toEqual([]);
  });

  it("404s on an unknown rule", async () => {
    await expect(rechargeRulesService.update(999, { minAmount: 999, per100: 1 }, ADMIN)).rejects.toMatchObject({ statusCode: 404 });
    await expect(rechargeRulesService.remove(999, ADMIN)).rejects.toMatchObject({ statusCode: 404 });
  });

  it.each([
    { minAmount: 19, per100: 2 },
    { minAmount: 50001, per100: 2 },
    { minAmount: 100.5, per100: 2 },
    { minAmount: 100, per100: -1 },
    { minAmount: 100, per100: 98 },
    { minAmount: 100, per100: 2.345 },
    { minAmount: "100", per100: 2 },
    {},
  ])("rejects invalid rule %j", async (input) => {
    await expect(rechargeRulesService.add(input, ADMIN)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(doc.save).not.toHaveBeenCalled();
  });

  it("accepts two-decimal rates", async () => {
    await expect(rechargeRulesService.add({ minAmount: 100, per100: 4.35 }, ADMIN)).resolves.toContainEqual({
      minAmount: 100,
      per100: 4.35,
    });
  });
});
