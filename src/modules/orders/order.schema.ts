import { z } from "../../shared/utils/zod";
import { RECHARGE_MIN_BDT, RECHARGE_MAX_BDT } from "./recharge";

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ObjectId");

export const createOrderBodySchema = z.object({
  offerId: objectIdSchema,
  offerType: z.enum(["NORMAL", "DRIVE"]),
  phone: z.string().regex(/^(?:\+?880|0)1[3-9]\d{8}$/, "Enter a valid Bangladeshi phone number"),
  pin: z.string().min(4, "পিন কমপক্ষে ৪ সংখ্যার হতে হবে").max(8, "পিন সর্বোচ্চ ৮ সংখ্যার হতে হবে"),
});
export type CreateOrderBody = z.infer<typeof createOrderBodySchema>;

export const adminCreateManualOrderBodySchema = z.object({
  userId: objectIdSchema,
  operatorId: objectIdSchema,
  offerId: objectIdSchema,
  offerType: z.enum(["NORMAL", "DRIVE"]),
  phone: z.string().regex(/^(?:\+?880|0)1[3-9]\d{8}$/, "Enter a valid Bangladeshi phone number"),
});
export type AdminCreateManualOrderBody = z.infer<typeof adminCreateManualOrderBodySchema>;

export const createRechargeBodySchema = z.object({
  operatorId: objectIdSchema,
  phone: z.string().regex(/^(?:\+?880|0)1[3-9]\d{8}$/, "Enter a valid Bangladeshi phone number"),
  amount: z
    .number()
    .int("রিচার্জের টাকা পূর্ণ সংখ্যা হতে হবে")
    .min(RECHARGE_MIN_BDT, `সর্বনিম্ন ${RECHARGE_MIN_BDT} টাকা রিচার্জ করা যাবে`)
    .max(RECHARGE_MAX_BDT, `সর্বোচ্চ ${RECHARGE_MAX_BDT} টাকা রিচার্জ করা যাবে`),
  pin: z.string().min(4, "পিন কমপক্ষে ৪ সংখ্যার হতে হবে").max(8, "পিন সর্বোচ্চ ৮ সংখ্যার হতে হবে"),
});
export type CreateRechargeBody = z.infer<typeof createRechargeBodySchema>;
