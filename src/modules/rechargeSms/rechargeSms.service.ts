import crypto from "crypto";
import { parseRechargeSms } from "../../sms/recharge/rechargeSms";
import { OrderModel, ActivationStatus } from "../orders/order.model";
import { WalletTransactionModel } from "../walletTransactions/walletTransaction.model";
import { notificationService } from "../notifications/notification.service";
import { auditLogService } from "../auditLogs/auditLog.service";
import { ActorType } from "../auditLogs/auditLog.model";
import { OrderStatus } from "../../shared/enums";
import { logger } from "../../config/logger";
import { RechargeSmsEventModel, RechargeSmsMatchStatus, RechargeSmsMatchStatusType } from "./rechargeSmsEvent.model";

/** Only orders placed this recently can be completed by a recharge SMS. */
const MATCH_WINDOW_MS = 24 * 60 * 60 * 1000;
const OPEN_STATUSES = [OrderStatus.ACTIVATION_PENDING, OrderStatus.PROCESSING];

export interface RechargeSmsResult {
  isRechargeSms: boolean;
  duplicate?: boolean;
  matched?: boolean;
  orderId?: string;
  reason?: RechargeSmsMatchStatusType;
}

/** The ways an order's userPhone may hold the same number. */
function phoneVariants(phone: string): string[] {
  const core = phone.slice(1); // 1XXXXXXXXX
  return [`0${core}`, `+880${core}`, `880${core}`];
}

type SmsCandidate = { offerType?: string; rechargeAmount?: number };

/**
 * Decide which open order (all already matching the SMS's number) the SMS
 * completes. Recharge orders also need the SMS amount to equal amount + bonus;
 * offer orders match by number alone. Anything unclear is left for the admin.
 */
export function pickOrderForRechargeSms<T extends SmsCandidate>(
  candidates: T[],
  smsAmounts: number[]
): { order: T } | { status: RechargeSmsMatchStatusType } {
  if (candidates.length === 0) return { status: RechargeSmsMatchStatus.NO_ORDER };

  const recharges = candidates.filter((c) => c.offerType === "RECHARGE");
  const offers = candidates.filter((c) => c.offerType !== "RECHARGE");
  const amountMatches = recharges.filter((c) => smsAmounts.includes((c.rechargeAmount ?? -1) / 100));

  if (amountMatches.length === 1) return { order: amountMatches[0] };
  if (amountMatches.length > 1) return { status: RechargeSmsMatchStatus.MULTIPLE_ORDERS };
  // A recharge is open on this number but the amount does not fit: the SMS may be
  // a short/partial recharge, so never complete anything on it.
  if (recharges.length > 0) return { status: RechargeSmsMatchStatus.AMOUNT_MISMATCH };

  if (offers.length === 1) return { order: offers[0] };
  return { status: RechargeSmsMatchStatus.MULTIPLE_ORDERS };
}

export const rechargeSmsService = {
  /**
   * Called for every SMS the listener forwards. When it is a recharge
   * confirmation and exactly one open order has that number, the order is
   * completed. Anything else leaves orders for the admin, as before.
   */
  async handleSms(content: string, sender?: string): Promise<RechargeSmsResult> {
    const text = (content || "").trim();
    const parsed = parseRechargeSms(text);
    if (!parsed) return { isRechargeSms: false };

    let event;
    try {
      event = await RechargeSmsEventModel.create({
        rawSms: text,
        sender,
        phones: parsed.phones,
        amounts: parsed.amounts,
        fingerprint: crypto.createHash("sha256").update(text).digest("hex"),
      });
    } catch (err: any) {
      if (err?.code === 11000) return { isRechargeSms: true, duplicate: true, matched: false };
      throw err;
    }

    const finish = async (status: RechargeSmsMatchStatusType, orderId?: any): Promise<RechargeSmsResult> => {
      event.status = status;
      if (orderId) event.matchedOrderId = orderId;
      await event.save();
      return status === RechargeSmsMatchStatus.MATCHED
        ? { isRechargeSms: true, matched: true, orderId: orderId.toString() }
        : { isRechargeSms: true, matched: false, reason: status };
    };

    const candidates = await OrderModel.find({
      orderStatus: { $in: OPEN_STATUSES },
      userPhone: { $in: parsed.phones.flatMap(phoneVariants) },
      createdAt: { $gte: new Date(Date.now() - MATCH_WINDOW_MS) },
    })
      .select("_id userId userPhone walletTransactionId offerType rechargeAmount")
      .limit(20);

    const picked = pickOrderForRechargeSms(candidates, parsed.amounts);
    if ("status" in picked) {
      if (picked.status !== RechargeSmsMatchStatus.NO_ORDER) {
        logger.info({ phones: parsed.phones, amounts: parsed.amounts, status: picked.status }, "Recharge SMS left for admin");
      }
      return finish(picked.status);
    }

    const candidate = picked.order;
    const now = new Date();
    // The status filter makes this safe against an admin completing it at the same moment.
    const order = await OrderModel.findOneAndUpdate(
      { _id: candidate._id, orderStatus: { $in: OPEN_STATUSES } },
      {
        $set: {
          orderStatus: OrderStatus.COMPLETED,
          activationStatus: ActivationStatus.COMPLETED,
          activationProcessedAt: now,
          completedAt: now,
          autoCompletedBySms: true,
          completionSms: text,
        },
      },
      { new: true }
    );
    if (!order) return finish(RechargeSmsMatchStatus.ALREADY_DONE);

    if (order.walletTransactionId) {
      await WalletTransactionModel.findByIdAndUpdate(order.walletTransactionId, { status: "COMPLETED" });
    }

    await auditLogService.log({
      actorType: ActorType.SYSTEM,
      action: "ORDER_AUTO_COMPLETED_BY_RECHARGE_SMS",
      entityType: "Order",
      entityId: order._id,
      metadata: { rechargeSmsEventId: event._id, sender },
    });

    await notificationService.send({
      userId: order.userId,
      type: "ORDER_COMPLETED",
      title: "Order Completed",
      message: `Your order for ${order.userPhone} has been completed successfully.`,
      referenceType: "Order",
      referenceId: order._id,
    });

    return finish(RechargeSmsMatchStatus.MATCHED, order._id);
  },
};
