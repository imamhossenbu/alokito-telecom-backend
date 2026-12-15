import { describe, it, expect, vi } from "vitest";
import { systemSettingsService } from "./systemSettings.service";
import { SystemSettingsModel } from "./systemSettings.model";

function load(buildNumber: number, latestVersion: string) {
  const item = { latestVersion, buildNumber, downloadUrl: "https://x/download/app", forceUpdate: false, releaseNotes: "" };
  const doc: any = SystemSettingsModel.hydrate({
    _id: "507f1f77bcf86cd799439011",
    appVersion: { customer: { ...item }, admin: { ...item } },
  });
  doc.save = vi.fn().mockResolvedValue(doc);
  vi.spyOn(SystemSettingsModel, "findOne").mockResolvedValue(doc);
}

describe("published app version (read by apps older than 1.1.0)", () => {
  it.each(["customer", "admin"] as const)("raises a stale %s version to a forced 1.1.5 from GitHub", async (app) => {
    load(13, "1.1.2");
    const v = (await systemSettingsService.getSettings()).appVersion[app];
    expect(v).toMatchObject({
      latestVersion: "1.1.5",
      buildNumber: 16,
      forceUpdate: true,
      downloadUrl: `https://github.com/imamhossenbu/drive-offer-customer-app/releases/latest/download/drive-offer-${app}.apk`,
    });
  });

  it("leaves a newer version alone", async () => {
    load(17, "1.1.6");
    const v = (await systemSettingsService.getSettings()).appVersion.customer;
    expect(v).toMatchObject({ latestVersion: "1.1.6", buildNumber: 17, forceUpdate: false });
  });
});
