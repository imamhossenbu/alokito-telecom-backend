import { z } from "zod";
import { systemSettingsService } from "./systemSettings.service";
import { RECHARGE_MAX_BDT, RECHARGE_MIN_BDT, RechargeRule } from "../orders/recharge";
import { AppError, NotFoundError, ValidationError } from "../../shared/errors/app-error";
import { auditLogService } from "../auditLogs/auditLog.service";
import { ActorType } from "../auditLogs/auditLog.model";

/** Guards against typing the price (98) instead of the discount (2). */
const MAX_PER_100 = 50;

const amountMessage = `টাকার পরিমাণ ${RECHARGE_MIN_BDT} থেকে ${RECHARGE_MAX_BDT} এর মধ্যে পূর্ণ সংখ্যা দিন`;
const per100Message = `১০০ টাকায় কত কম তা ০ থেকে ${MAX_PER_100} এর মধ্যে দিন (দশমিকের পর সর্বোচ্চ ২ ঘর)`;

const ruleSchema = z.object({
  minAmount: z
    .number({ message: amountMessage })
    .int(amountMessage)
    .min(RECHARGE_MIN_BDT, amountMessage)
    .max(RECHARGE_MAX_BDT, amountMessage),
  per100: z
    .number({ message: per100Message })
    .min(0, per100Message)
    .max(MAX_PER_100, per100Message)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, per100Message),
});

function parseRule(input: unknown): RechargeRule {
  const parsed = ruleSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

/** Rules are identified by `minAmount`, which is unique. */
async function change(
  adminId: string,
  action: string,
  metadata: Record<string, unknown>,
  apply: (rules: RechargeRule[]) => RechargeRule[],
): Promise<RechargeRule[]> {
  const settings = await systemSettingsService.getSettings();
  const next = apply(toPlain(settings.rechargeRules)).sort((a, b) => a.minAmount - b.minAmount);
  settings.rechargeRules = next;
  settings.markModified("rechargeRules");
  await settings.save();
  await auditLogService.log({
    actorType: ActorType.ADMIN,
    actorId: adminId,
    action,
    entityType: "SystemSettings",
    metadata,
  });
  return next;
}

function toPlain(rules: RechargeRule[] | undefined): RechargeRule[] {
  return (rules ?? []).map((r) => ({ minAmount: r.minAmount, per100: r.per100 }));
}

function assertFree(rules: RechargeRule[], minAmount: number) {
  if (rules.some((r) => r.minAmount === minAmount)) {
    throw new AppError("VALIDATION_ERROR", `${minAmount} টাকার নিয়ম আগে থেকেই আছে, সেটি এডিট করুন`, 409);
  }
}

function assertExists(rules: RechargeRule[], minAmount: number) {
  if (!rules.some((r) => r.minAmount === minAmount)) {
    throw new NotFoundError("NOT_FOUND", "এই নিয়মটি আর নেই, পেজটি রিফ্রেশ করুন");
  }
}

export const rechargeRulesService = {
  async list(): Promise<RechargeRule[]> {
    const settings = await systemSettingsService.getSettings();
    return toPlain(settings.rechargeRules).sort((a, b) => a.minAmount - b.minAmount);
  },

  async add(input: unknown, adminId: string): Promise<RechargeRule[]> {
    const rule = parseRule(input);
    return change(adminId, "RECHARGE_RULE_ADDED", { ...rule }, (rules) => {
      assertFree(rules, rule.minAmount);
      return [...rules, rule];
    });
  },

  async update(minAmount: number, input: unknown, adminId: string): Promise<RechargeRule[]> {
    const rule = parseRule(input);
    return change(adminId, "RECHARGE_RULE_UPDATED", { previousMinAmount: minAmount, ...rule }, (rules) => {
      assertExists(rules, minAmount);
      const others = rules.filter((r) => r.minAmount !== minAmount);
      assertFree(others, rule.minAmount);
      return [...others, rule];
    });
  },

  async remove(minAmount: number, adminId: string): Promise<RechargeRule[]> {
    return change(adminId, "RECHARGE_RULE_DELETED", { minAmount }, (rules) => {
      assertExists(rules, minAmount);
      return rules.filter((r) => r.minAmount !== minAmount);
    });
  },
};
