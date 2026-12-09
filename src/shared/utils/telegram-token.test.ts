import { describe, it, expect, afterEach } from "vitest";
import { getTelegramBotToken } from "./telegram-token";

describe("getTelegramBotToken", () => {
  const original = process.env.TELEGRAM_BOT_TOKEN;
  afterEach(() => {
    if (original === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = original;
  });

  it("uses the token saved in admin settings first", () => {
    process.env.TELEGRAM_BOT_TOKEN = "env-token";
    expect(getTelegramBotToken({ smsIntegration: { telegramBotToken: "settings-token" } })).toBe("settings-token");
  });

  it("falls back to the TELEGRAM_BOT_TOKEN env var", () => {
    process.env.TELEGRAM_BOT_TOKEN = "env-token";
    expect(getTelegramBotToken({ smsIntegration: { telegramBotToken: "" } })).toBe("env-token");
    expect(getTelegramBotToken(undefined)).toBe("env-token");
  });

  it("returns empty (Telegram off) when neither is set — never a built-in token", () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    expect(getTelegramBotToken({})).toBe("");
  });
});
