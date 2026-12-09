/**
 * The Telegram bot token: admin settings first, then the TELEGRAM_BOT_TOKEN
 * env var. Empty means Telegram alerts are off. Never hard-code a token here.
 */
export function getTelegramBotToken(settings?: { smsIntegration?: { telegramBotToken?: string } } | null): string {
  return (settings?.smsIntegration?.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "").trim();
}
