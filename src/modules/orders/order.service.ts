import mongoose, { Types } from "mongoose";
import { orderRepository } from "./order.repository";
import { OrderModel, ActivationStatus } from "./order.model";
import { OfferModel } from "../offers/offer.model";
import { OperatorModel } from "../operators/operator.model";
import { DriveOfferModel } from "../driveOffers/driveOffer.model";
import { userRepository } from "../users/user.repository";
import { operatorRepository } from "../operators/operator.repository";
import { walletRepository } from "../wallets/wallet.repository";
import { walletTransactionRepository } from "../walletTransactions/walletTransaction.repository";
import { ORDER_STATE_TRANSITIONS, OrderStatus, OrderStatusType } from "../../shared/enums";
import { AppError, NotFoundError, ConflictError, ForbiddenError } from "../../shared/errors/app-error";
import { poishaToBdt, bdtToPoisha } from "../../shared/utils/money";
import { auditLogService } from "../auditLogs/auditLog.service";
import { ActorType } from "../auditLogs/auditLog.model";
import { notificationService } from "../notifications/notification.service";
import { broadcastToAdmins } from "../../config/socket";
import { logger } from "../../config/logger";
import { rechargeDiscountPoisha } from "./recharge";
import { rechargeRulesService } from "../systemSettings/rechargeRules.service";

function escapeHtml(value: unknown): string {
  return String(value ?? "-")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function validateStateTransition(current: OrderStatusType, target: OrderStatusType) {
  const allowed = ORDER_STATE_TRANSITIONS[current];
  if (!allowed || !allowed.includes(target)) {
    throw new AppError(
      "ORDER_INVALID_STATE",
      `Invalid order status transition from ${current} to ${target}`,
      400
    );
  }
}

type WalletOrderFields = {
  operatorId: Types.ObjectId;
  offerId?: Types.ObjectId;
  offerType: "NORMAL" | "DRIVE" | "RECHARGE";
  offerName: string;
  offerValue: string;
  validity: string;
  rechargeAmount?: number;
  bonusAmount?: number;
};

type ResolvedWalletOrder = {
  /** Integer poisha debited from the wallet */
  price: number;
  orderFields: WalletOrderFields;
  txDescription: string;
  txMetadata: Record<string, unknown>;
};

type WalletOrderResult = {
  orderId: string;
  orderNumber: string;
  status: OrderStatusType;
  remainingWalletBalance: number;
};

type WalletOrderNotify = {
  customerTitle: string;
  customerMessage: string;
  socketNotificationTitle: (orderNumber: string) => string;
  socketNotificationMessage: string;
  telegramText: (ctx: {
    orderNumber: string;
    operatorName?: string;
    customerName?: string;
    customerPhone?: string;
    timeBd: string;
  }) => string;
};

/**
 * Shared wallet-paid order placement: PIN check, product resolution, balance
 * check, atomic debit, order + wallet transaction, then customer/admin alerts.
 * `resolve` runs inside the transaction after the PIN check.
 */
async function placeWalletOrder(params: {
  userId: string;
  phone: string;
  pin: string;
  resolve: (session: mongoose.ClientSession) => Promise<ResolvedWalletOrder>;
  notify: WalletOrderNotify;
}): Promise<WalletOrderResult> {
  const { userId, phone, pin, resolve, notify } = params;
  const mongoSession = await mongoose.startSession();
  try {
    let result: WalletOrderResult | undefined;
    let operatorId: Types.ObjectId | undefined;
    let customerName: string | undefined;
    let customerPhone: string | undefined;
    await mongoSession.withTransaction(async () => {
      // 0. Verify Customer PIN
      const user = await userRepository.findById(userId, true);
      if (!user) {
        throw new NotFoundError("USER_NOT_FOUND", "User not found");
      }
      if (!pin || pin.trim().length === 0) {
        throw new AppError("VALIDATION_ERROR", "দয়া করে আপনার সিকিউরিটি পিন নম্বর প্রদান করুন।", 400);
      }
      const { verifyPin } = await import("../../shared/utils/pin");
      const isPinCorrect = await verifyPin(user.pinHash, pin.trim());
      if (!isPinCorrect) {
        throw new AppError("AUTH_INVALID_CREDENTIALS", "আপনার সিকিউরিটি পিন সঠিক নয়। সঠিক পিন দিন।", 400);
      }

      // 1. Resolve what is being bought (offer or recharge)
      const resolved = await resolve(mongoSession);
      const price = resolved.price; // in poisha

      // 2. Fetch customer wallet
      const wallet = await walletRepository.findByUserId(userId, mongoSession);
      if (!wallet) {
        throw new NotFoundError("WALLET_NOT_FOUND", "Wallet not found for user");
      }
      if (wallet.status !== "ACTIVE") {
        throw new ForbiddenError("Wallet is blocked. Contact support.");
      }

      // 3. Verify sufficient balance
      if (wallet.balance < price) {
        const balanceBdt = poishaToBdt(wallet.balance);
        const requiredBdt = poishaToBdt(price);
        const shortfallBdt = requiredBdt - balanceBdt;

        throw new AppError(
          "INSUFFICIENT_BALANCE",
          "Insufficient wallet balance.",
          400,
          {
            balance: balanceBdt,
            required: requiredBdt,
            shortfall: shortfallBdt,
          }
        );
      }

      // 4. Debit wallet atomically
      const debited = await walletRepository.debitBalance(
        new Types.ObjectId(userId),
        price,
        wallet.version,
        mongoSession
      );
      if (!debited) {
        throw new ConflictError("IDEMPOTENCY_CONFLICT", "Transaction conflict. Please try again.");
      }

      // 5. Create order
      const order = await orderRepository.create(
        {
          userId: new Types.ObjectId(userId),
          userPhone: phone,
          ...resolved.orderFields,
          price,
          paymentMethod: "WALLET",
          orderSource: "CUSTOMER",
          orderStatus: OrderStatus.ACTIVATION_PENDING,
          activationStatus: ActivationStatus.PENDING,
        },
        mongoSession
      );

      // 6. Create Wallet Transaction log
      const balanceBefore = wallet.balance;
      const balanceAfter = wallet.balance - price;
      const wTx = await walletTransactionRepository.create(
        {
          userId: new Types.ObjectId(userId),
          walletId: wallet._id,
          type: "PURCHASE",
          direction: "DEBIT",
          amount: price,
          balanceBefore,
          balanceAfter,
          referenceType: "ORDER",
          referenceId: order._id,
          status: "PENDING",
          description: resolved.txDescription,
          metadata: { ...resolved.txMetadata, orderNumber: order.orderNumber },
        },
        mongoSession
      );

      // Link walletTransactionId to order
      order.walletTransactionId = wTx._id;
      await order.save({ session: mongoSession });

      operatorId = resolved.orderFields.operatorId;
      customerName = user.name;
      customerPhone = user.phone;

      result = {
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        status: order.orderStatus,
        remainingWalletBalance: poishaToBdt(balanceAfter),
      };
    });

    if (!result) {
      throw new AppError("INTERNAL_ERROR", "Order creation failed", 500);
    }
    const placed: WalletOrderResult = result;

    await auditLogService.log({
      actorType: ActorType.CUSTOMER,
      actorId: userId,
      action: "ORDER_CREATED",
      entityType: "Order",
      entityId: placed.orderId,
      metadata: { orderNumber: placed.orderNumber },
    });

    // Send notification to customer
    await notificationService.send({
      userId: new Types.ObjectId(userId),
      type: "ORDER_CREATED",
      title: notify.customerTitle,
      message: notify.customerMessage,
      referenceType: "Order",
      referenceId: new Types.ObjectId(placed.orderId),
    });

    // Broadcast real-time order event to all administrators for instant voice/sound alerts
    try {
      broadcastToAdmins("new_order", {
        orderId: placed.orderId,
        orderNumber: placed.orderNumber,
        offerName: (placed as any).offerName,
        phone: phone,
        price: (placed as any).price,
        status: "PENDING",
        createdAt: new Date(),
      });
      broadcastToAdmins("new_notification", {
        id: `ord_pend_${placed.orderId}`,
        type: "ORDER",
        title: notify.socketNotificationTitle(placed.orderNumber),
        message: notify.socketNotificationMessage,
        createdAt: new Date(),
      });
    } catch (err) {
      // Socket broadcast shouldn't fail order transaction
    }

    // Telegram alert to the admin group (same chats as payment SMS alerts).
    // Fire-and-forget so a slow Telegram API never delays the customer.
    void (async () => {
      const operator = operatorId
        ? await operatorRepository.findById(operatorId.toString()).catch(() => null)
        : null;
      const timeBd = new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka", hour12: true });
      const text = notify.telegramText({
        orderNumber: placed.orderNumber,
        operatorName: operator?.name,
        customerName,
        customerPhone,
        timeBd,
      });
      const { smsWebhookService } = await import("../smsWebhook/smsWebhook.service");
      await smsWebhookService.notifyAdminsTelegram(text);
    })().catch((err) => logger.warn({ err }, "Order Telegram alert failed"));

    return placed;
  } finally {
    await mongoSession.endSession();
  }
}

export const orderService = {
  // ── Customer: Buy offer using wallet balance ──────────
  async createOrder(
    userId: string,
    offerId: string,
    offerType: "NORMAL" | "DRIVE",
    phone: string,
    pin: string
  ) {
    let info: {
      offerName?: string;
      offerValue?: string;
      validity?: string;
      activationCode?: string;
      price?: number;
    } = {};
    return placeWalletOrder({
      userId,
      phone,
      pin,
      resolve: async (mongoSession) => {
        // Fetch offer and ensure active
        let offer: any;
        if (offerType === "NORMAL") {
          offer = await OfferModel.findById(offerId).session(mongoSession);
        } else {
          offer = await DriveOfferModel.findById(offerId).session(mongoSession);
        }

        if (!offer) {
          throw new NotFoundError("OFFER_NOT_FOUND", "Offer not found");
        }
        if (offer.status !== "ACTIVE") {
          throw new AppError("OFFER_INACTIVE", "This offer is currently inactive", 400);
        }

        const offerName = offer.name || offer.offerName;
        info = {
          offerName,
          offerValue: offer.offerValue,
          validity: offer.validity,
          activationCode: offer.activationCode,
          price: offer.sellingPrice,
        };
        return {
          price: offer.sellingPrice,
          orderFields: {
            operatorId: offer.operatorId,
            offerId: offer._id,
            offerType,
            offerName,
            offerValue: offer.offerValue,
            validity: offer.validity,
          },
          txDescription: `Purchased offer: ${offerName} (${phone})`,
          txMetadata: { recipientPhone: phone, offerName },
        };
      },
      notify: {
        customerTitle: "Order Placed",
        customerMessage: `Your order for ${phone} has been received and is pending activation.`,
        socketNotificationTitle: (orderNumber) => `নতুন অফার অর্ডার: ${orderNumber}`,
        socketNotificationMessage: `${phone} নম্বরে নতুন অফার অর্ডার এসেছে`,
        telegramText: (ctx) =>
          `🛒 <b>নতুন অফার অর্ডার এসেছে!</b>\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `🧾 <b>অর্ডার নং:</b> <code>${escapeHtml(ctx.orderNumber)}</code>\n` +
          `📶 <b>অপারেটর:</b> ${escapeHtml(ctx.operatorName)}\n` +
          `🎁 <b>অফার:</b> ${escapeHtml(info.offerName)}\n` +
          (info.offerValue ? `📦 <b>প্যাক:</b> ${escapeHtml(info.offerValue)}\n` : "") +
          (info.validity ? `⏳ <b>মেয়াদ:</b> ${escapeHtml(info.validity)}\n` : "") +
          `💵 <b>মূল্য:</b> ৳${poishaToBdt(info.price ?? 0).toFixed(2)}\n` +
          `📱 <b>যে নম্বরে অফার দিতে হবে:</b> <code>${escapeHtml(phone)}</code>\n` +
          (info.activationCode ? `🔢 <b>কোড:</b> <code>${escapeHtml(info.activationCode)}</code>\n` : "") +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>কাস্টমার:</b> ${escapeHtml(ctx.customerName)} (<code>${escapeHtml(ctx.customerPhone)}</code>)\n` +
          `🕒 <b>সময়:</b> ${ctx.timeBd}\n` +
          `📊 <b>স্ট্যাটাস:</b> 🟡 পেন্ডিং\n` +
          `ℹ️ অফার চালু করে এডমিন অ্যাপ থেকে অর্ডারটি Complete করুন।`,
      },
    });
  },

  // ── Customer: Mobile recharge paid from wallet ────────
  // Wallet is debited `amountBdt`; the number receives amountBdt + bonus.
  async createRecharge(
    userId: string,
    operatorId: string,
    phone: string,
    amountBdt: number,
    pin: string
  ) {
    const amount = bdtToPoisha(amountBdt);
    const discount = rechargeDiscountPoisha(amountBdt, await rechargeRulesService.list());
    const discountBdt = poishaToBdt(discount);
    const debitBdt = poishaToBdt(amount - discount);
    const placed = await placeWalletOrder({
      userId,
      phone,
      pin,
      resolve: async (mongoSession) => {
        const operator = await OperatorModel.findById(operatorId).session(mongoSession);
        if (!operator) {
          throw new NotFoundError("OPERATOR_NOT_FOUND", "Operator not found");
        }
        if (operator.status !== "ACTIVE") {
          throw new AppError("OPERATOR_INACTIVE", "এই অপারেটরে এখন রিচার্জ বন্ধ আছে", 400);
        }
        return {
          price: amount - discount,
          orderFields: {
            operatorId: operator._id,
            offerType: "RECHARGE",
            offerName: "মোবাইল রিচার্জ",
            offerValue: `৳${amountBdt}`,
            validity: "-",
            rechargeAmount: amount,
            discountAmount: discount,
          },
          txDescription: `Mobile recharge ৳${amountBdt} (৳${discountBdt} off) to ${phone}`,
          txMetadata: {
            recipientPhone: phone,
            rechargeAmount: amount,
            discountAmount: discount,
          },
        };
      },
      notify: {
        customerTitle: "Recharge Requested",
        customerMessage: `Recharge request for ${phone} (৳${amountBdt}) received.`,
        socketNotificationTitle: (orderNumber) => `নতুন রিচার্জ: ${orderNumber}`,
        socketNotificationMessage: `${phone} নম্বরে ৳${amountBdt} রিচার্জ`,
        telegramText: (ctx) =>
          `📲 <b>নতুন মোবাইল রিচার্জ রিকোয়েস্ট!</b>\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `🧾 <b>অর্ডার নং:</b> <code>${escapeHtml(ctx.orderNumber)}</code>\n` +
          `📶 <b>অপারেটর:</b> ${escapeHtml(ctx.operatorName)}\n` +
          `💵 <b>রিচার্জ করতে হবে:</b> ৳${amountBdt}\n` +
          `🎁 <b>ছাড়:</b> ৳${discountBdt}\n` +
          `💳 <b>Wallet থেকে কাটা:</b> ৳${debitBdt}\n` +
          `📱 <b>নম্বর:</b> <code>${escapeHtml(phone)}</code>\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>কাস্টমার:</b> ${escapeHtml(ctx.customerName)} (<code>${escapeHtml(ctx.customerPhone)}</code>)\n` +
          `🕒 <b>সময়:</b> ${ctx.timeBd}\n` +
          `📊 <b>স্ট্যাটাস:</b> 🟡 পেন্ডিং\n` +
          `ℹ️ রিচার্জ করে এডমিন অ্যাপ থেকে অর্ডারটি Complete করুন।`,
      },
    });
    return { ...placed, rechargeAmount: amountBdt, discountAmount: discountBdt, debitedAmount: debitBdt };
  },

  // ── Admin: Create manual order ────────────────────────
  async adminCreateManualOrder(
    data: {
      userId: string;
      operatorId: string;
      offerId: string;
      offerType: "NORMAL" | "DRIVE";
      phone: string;
    },
    adminId: string
  ) {
    const user = await userRepository.findById(data.userId);
    if (!user) {
      throw new NotFoundError("USER_NOT_FOUND", "User not found");
    }

    const operator = await operatorRepository.findById(data.operatorId);
    if (!operator) {
      throw new NotFoundError("NOT_FOUND", "Operator not found");
    }

    let offer: any;
    if (data.offerType === "NORMAL") {
      offer = await OfferModel.findById(data.offerId);
    } else {
      offer = await DriveOfferModel.findById(data.offerId);
    }

    if (!offer) {
      throw new NotFoundError("OFFER_NOT_FOUND", "Offer not found");
    }

    // Manual admin orders don't debit user wallet by default.
    const order = await orderRepository.create({
      userId: new Types.ObjectId(data.userId),
      userPhone: data.phone,
      operatorId: new Types.ObjectId(data.operatorId),
      offerId: offer._id,
      offerType: data.offerType,
      offerName: offer.name || offer.offerName,
      offerValue: offer.offerValue,
      validity: offer.validity,
      price: offer.sellingPrice,
      paymentMethod: "MANUAL",
      orderSource: "ADMIN_MANUAL",
      orderStatus: OrderStatus.ACTIVATION_PENDING,
      activationStatus: ActivationStatus.PENDING,
    });

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_CREATED",
      entityType: "Order",
      entityId: order._id,
      metadata: { orderNumber: order.orderNumber, isManual: true },
    });

    return order;
  },

  // ── Admin: Process order (ACTIVATION_PENDING -> PROCESSING) ──
  async adminProcessOrder(orderId: string, adminId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }

    validateStateTransition(order.orderStatus, OrderStatus.PROCESSING);

    order.orderStatus = OrderStatus.PROCESSING;
    order.activationStatus = ActivationStatus.PROCESSING;
    order.activationProcessedBy = new Types.ObjectId(adminId);
    order.activationProcessedAt = new Date();
    await order.save();

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_PROCESSED",
      entityType: "Order",
      entityId: order._id,
    });

    await notificationService.send({
      userId: order.userId,
      type: "ORDER_PROCESSING",
      title: "Order Processing",
      message: `Your order for ${order.userPhone} is now being processed.`,
      referenceType: "Order",
      referenceId: order._id,
    });

    return order;
  },

  // ── Admin: Complete order (PROCESSING -> COMPLETED) ──
  async adminCompleteOrder(orderId: string, adminId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }

    validateStateTransition(order.orderStatus, OrderStatus.COMPLETED);

    order.orderStatus = OrderStatus.COMPLETED;
    order.activationStatus = ActivationStatus.COMPLETED;
    order.completedAt = new Date();
    await order.save();

    // Mark linked transaction as COMPLETED
    if (order.walletTransactionId) {
      const { WalletTransactionModel } = await import("../walletTransactions/walletTransaction.model");
      await WalletTransactionModel.findByIdAndUpdate(order.walletTransactionId, { status: "COMPLETED" });
    }

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_COMPLETED",
      entityType: "Order",
      entityId: order._id,
    });

    await notificationService.send({
      userId: order.userId,
      type: "ORDER_COMPLETED",
      title: "Order Completed",
      message: `Your order for ${order.userPhone} has been completed successfully.`,
      referenceType: "Order",
      referenceId: order._id,
    });

    return order;
  },

  // ── Admin: Fail order (ACTIVATION_PENDING/PROCESSING -> FAILED) ──
  async adminFailOrder(orderId: string, failureReason: string, adminId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }

    validateStateTransition(order.orderStatus, OrderStatus.FAILED);

    order.orderStatus = OrderStatus.FAILED;
    order.activationStatus = ActivationStatus.FAILED;
    order.failureReason = failureReason;
    await order.save();

    // Automatically refund wallet if order was paid by wallet and not yet refunded
    if (order.paymentMethod === "WALLET" && order.price > 0) {
      try {
        const wallet = await walletRepository.findByUserId(order.userId);
        if (wallet) {
          const balanceBefore = wallet.balance;
          const balanceAfter = wallet.balance + order.price;
          await walletRepository.creditBalance(order.userId, order.price);

          const { WalletTransactionModel } = await import("../walletTransactions/walletTransaction.model");
          if (order.walletTransactionId) {
            await WalletTransactionModel.findByIdAndUpdate(order.walletTransactionId, { status: "FAILED" });
          }

          await walletTransactionRepository.create({
            userId: order.userId,
            walletId: wallet._id,
            type: "REFUND",
            direction: "CREDIT",
            amount: order.price,
            balanceBefore,
            balanceAfter,
            referenceType: "ORDER",
            referenceId: order._id,
            status: "REFUNDED",
            description: `Refund for failed order ${order.orderNumber} (${order.offerName})`,
            metadata: {
              orderNumber: order.orderNumber,
              recipientPhone: order.userPhone,
            },
          });
        }
      } catch (err) {
        logger.error({ err, orderId: order._id }, "Failed to auto-refund on failOrder");
      }
    }

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_FAILED",
      entityType: "Order",
      entityId: order._id,
      metadata: { failureReason },
    });

    await notificationService.send({
      userId: order.userId,
      type: "ORDER_FAILED",
      title: "Order Failed & Refunded",
      message: `Your order for ${order.userPhone} has failed (${failureReason}). Money has been refunded to your wallet.`,
      referenceType: "Order",
      referenceId: order._id,
    });

    return order;
  },

  // ── Admin: Cancel order (ACTIVATION_PENDING -> CANCELLED) ──
  async adminCancelOrder(orderId: string, adminId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }

    validateStateTransition(order.orderStatus, OrderStatus.CANCELLED);

    order.orderStatus = OrderStatus.CANCELLED;
    order.activationStatus = ActivationStatus.FAILED;
    order.failureReason = "Cancelled by Administrator";
    await order.save();

    // Automatically refund wallet if order was paid by wallet and not yet refunded
    if (order.paymentMethod === "WALLET" && order.price > 0) {
      try {
        const wallet = await walletRepository.findByUserId(order.userId);
        if (wallet) {
          const balanceBefore = wallet.balance;
          const balanceAfter = wallet.balance + order.price;
          await walletRepository.creditBalance(order.userId, order.price);

          const { WalletTransactionModel } = await import("../walletTransactions/walletTransaction.model");
          if (order.walletTransactionId) {
            await WalletTransactionModel.findByIdAndUpdate(order.walletTransactionId, { status: "CANCELLED" });
          }

          await walletTransactionRepository.create({
            userId: order.userId,
            walletId: wallet._id,
            type: "REFUND",
            direction: "CREDIT",
            amount: order.price,
            balanceBefore,
            balanceAfter,
            referenceType: "ORDER",
            referenceId: order._id,
            status: "REFUNDED",
            description: `Refund for cancelled order ${order.orderNumber} (${order.offerName})`,
            metadata: {
              orderNumber: order.orderNumber,
              recipientPhone: order.userPhone,
            },
          });
        }
      } catch (err) {
        logger.error({ err, orderId: order._id }, "Failed to auto-refund on cancelOrder");
      }
    }

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_CANCELLED",
      entityType: "Order",
      entityId: order._id,
    });

    await notificationService.send({
      userId: order.userId,
      type: "ORDER_FAILED",
      title: "Order Cancelled & Refunded",
      message: `Your order for ${order.userPhone} was cancelled. ৳${poishaToBdt(order.price).toFixed(2)} has been refunded to your wallet.`,
      referenceType: "Order",
      referenceId: order._id,
    });

    return order;
  },

  // ── Customer: View orders ─────────────────────────────
  async getCustomerOrders(userId: string, page = 1, limit = 20) {
    return orderRepository.findAll({ userId: new Types.ObjectId(userId) }, page, limit);
  },

  async getCustomerOrderById(userId: string, orderId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }
    // Prevent IDOR (spec 122)
    if (order.userId._id.toString() !== userId) {
      throw new AppError("UNAUTHORIZED", "Access denied", 401);
    }
    return order;
  },

  // ── Admin: View orders ────────────────────────────────
  async adminGetOrders(query: Record<string, any>, page = 1, limit = 20) {
    const filter: Record<string, any> = {};
    if (query.userId) filter.userId = new Types.ObjectId(query.userId);
    if (query.status) filter.orderStatus = query.status;
    if (query.orderSource) filter.orderSource = query.orderSource;
    if (["NORMAL", "DRIVE", "RECHARGE"].includes(query.offerType)) filter.offerType = query.offerType;
    return orderRepository.findAll(filter, page, limit);
  },

  async adminGetOrderById(orderId: string) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }
    return order;
  },

  async adminUpdateOrder(
    orderId: string,
    data: {
      userPhone?: string;
      price?: number;
      orderStatus?: string;
      notes?: string;
      failureReason?: string;
      refundReason?: string;
    },
    adminId: string
  ) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError("ORDER_NOT_FOUND", "Order not found");
    }

    if (data.userPhone) {
      order.userPhone = data.userPhone.trim();
    }
    if (data.price !== undefined) {
      const p = Number(data.price);
      // `price` in the admin PATCH body is always BDT (admin Edit Order sends BDT); never guess the unit.
      order.price = bdtToPoisha(p);
    }
    if (data.notes !== undefined) {
      (order as any).notes = data.notes;
    }
    if (data.failureReason !== undefined) {
      order.failureReason = data.failureReason;
    }
    if (data.refundReason !== undefined) {
      order.refundReason = data.refundReason;
    }
    if (data.orderStatus) {
      const targetStatus = data.orderStatus.toUpperCase();
      if (Object.values(OrderStatus).includes(targetStatus as any)) {
        order.orderStatus = targetStatus as any;
        if (targetStatus === OrderStatus.COMPLETED) {
          order.activationStatus = ActivationStatus.COMPLETED;
          order.completedAt = new Date();
        } else if (targetStatus === OrderStatus.PROCESSING) {
          order.activationStatus = ActivationStatus.PROCESSING;
          order.activationProcessedBy = new Types.ObjectId(adminId);
          order.activationProcessedAt = new Date();
        } else if (targetStatus === OrderStatus.FAILED) {
          order.activationStatus = ActivationStatus.FAILED;
        }
      }
    }

    await order.save();

    await auditLogService.log({
      actorType: ActorType.ADMIN,
      actorId: adminId,
      action: "ADMIN_ORDER_UPDATED",
      entityType: "Order",
      entityId: order._id,
      metadata: { orderNumber: order.orderNumber, updates: data },
    });

    return order;
  },
};
