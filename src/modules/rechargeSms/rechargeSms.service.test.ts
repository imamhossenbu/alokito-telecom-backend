import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { rechargeSmsService } from "./rechargeSms.service";
import { RechargeSmsEventModel } from "./rechargeSmsEvent.model";
import { OrderModel } from "../orders/order.model";
import { notificationService } from "../notifications/notification.service";
import { auditLogService } from "../auditLogs/auditLog.service";
import { OrderStatus } from "../../shared/enums";

vi.mock("./rechargeSmsEvent.model", () => ({
  RechargeSmsEventModel: { create: vi.fn() },
  RechargeSmsMatchStatus: {
    MATCHED: "MATCHED",
    NO_ORDER: "NO_ORDER",
    MULTIPLE_ORDERS: "MULTIPLE_ORDERS",
    ALREADY_DONE: "ALREADY_DONE",
    AMOUNT_MISMATCH: "AMOUNT_MISMATCH",
  },
}));
vi.mock("../orders/order.model", () => ({
  OrderModel: { find: vi.fn(), findOneAndUpdate: vi.fn() },
  ActivationStatus: { COMPLETED: "COMPLETED" },
}));
vi.mock("../walletTransactions/walletTransaction.model", () => ({
  WalletTransactionModel: { findByIdAndUpdate: vi.fn() },
}));
vi.mock("../notifications/notification.service");
vi.mock("../auditLogs/auditLog.service");

const SMS = "Recharge of Tk 100 to 01712345678 is successful. TrxID ABC123";

function mockFind(orders: any[]) {
  vi.mocked(OrderModel.find).mockReturnValue({
    select: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue(orders) }),
  } as any);
}

function pendingOrder(id = "507f1f77bcf86cd799439013") {
  return {
    _id: new Types.ObjectId(id),
    userId: new Types.ObjectId("507f1f77bcf86cd799439012"),
    userPhone: "01712345678",
    orderStatus: OrderStatus.ACTIVATION_PENDING,
  };
}

describe("rechargeSmsService.handleSms", () => {
  let event: any;

  beforeEach(() => {
    vi.clearAllMocks();
    event = { _id: new Types.ObjectId(), save: vi.fn().mockResolvedValue(true) };
    vi.mocked(RechargeSmsEventModel.create).mockResolvedValue(event);
  });

  it("does nothing for an SMS that is not a recharge confirmation", async () => {
    const r = await rechargeSmsService.handleSms("You have received Tk 500 from 01712345678. TrxID 9X");
    expect(r.isRechargeSms).toBe(false);
    expect(RechargeSmsEventModel.create).not.toHaveBeenCalled();
    expect(OrderModel.find).not.toHaveBeenCalled();
  });

  it("does not complete a recharge order when the SMS amount differs", async () => {
    mockFind([{ ...pendingOrder(), offerType: "RECHARGE", rechargeAmount: 102000 }]);

    const r = await rechargeSmsService.handleSms("Recharge of Tk 1000 to 01712345678 is successful", "GP");

    expect(r).toMatchObject({ isRechargeSms: true, matched: false, reason: "AMOUNT_MISMATCH" });
    expect(OrderModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(event.status).toBe("AMOUNT_MISMATCH");
  });

  it("completes a recharge order when the SMS amount equals amount + bonus", async () => {
    const order = { ...pendingOrder(), offerType: "RECHARGE", rechargeAmount: 102000 };
    mockFind([order]);
    vi.mocked(OrderModel.findOneAndUpdate).mockResolvedValue({ ...order, orderStatus: OrderStatus.COMPLETED } as any);

    const r = await rechargeSmsService.handleSms("Recharge of Tk 1,020.00 to 01712345678 is successful", "GP");

    expect(r).toMatchObject({ matched: true, orderId: order._id.toString() });
  });

  it("auto-completes the one pending order for the recharged number", async () => {
    const order = pendingOrder();
    mockFind([order]);
    vi.mocked(OrderModel.findOneAndUpdate).mockResolvedValue({ ...order, orderStatus: OrderStatus.COMPLETED } as any);

    const r = await rechargeSmsService.handleSms(SMS, "GP");

    expect(r).toMatchObject({ isRechargeSms: true, matched: true, orderId: order._id.toString() });
    const [filter, update] = vi.mocked(OrderModel.findOneAndUpdate).mock.calls[0] as any[];
    expect(filter._id).toEqual(order._id);
    expect(filter.orderStatus.$in).toEqual([OrderStatus.ACTIVATION_PENDING, OrderStatus.PROCESSING]);
    expect(update.$set.orderStatus).toBe(OrderStatus.COMPLETED);
    expect(update.$set.autoCompletedBySms).toBe(true);
    expect(update.$set.completionSms).toBe(SMS);
    expect(notificationService.send).toHaveBeenCalledWith(expect.objectContaining({ type: "ORDER_COMPLETED" }));
    expect(auditLogService.log).toHaveBeenCalledWith(expect.objectContaining({ actorType: "SYSTEM" }));
    expect(event.status).toBe("MATCHED");
    expect(event.matchedOrderId).toEqual(order._id);
  });

  it("searches pending orders by every way the number may be stored", async () => {
    mockFind([]);
    await rechargeSmsService.handleSms(SMS);
    const [query] = vi.mocked(OrderModel.find).mock.calls[0] as any[];
    expect(query.userPhone.$in).toEqual(
      expect.arrayContaining(["01712345678", "+8801712345678", "8801712345678"])
    );
  });

  it("leaves orders alone when the number has more than one pending order", async () => {
    mockFind([pendingOrder("507f1f77bcf86cd799439013"), pendingOrder("507f1f77bcf86cd799439014")]);
    const r = await rechargeSmsService.handleSms(SMS);
    expect(r).toMatchObject({ isRechargeSms: true, matched: false, reason: "MULTIPLE_ORDERS" });
    expect(OrderModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(event.status).toBe("MULTIPLE_ORDERS");
  });

  it("records the SMS when no pending order has that number", async () => {
    mockFind([]);
    const r = await rechargeSmsService.handleSms(SMS);
    expect(r).toMatchObject({ isRechargeSms: true, matched: false, reason: "NO_ORDER" });
    expect(event.status).toBe("NO_ORDER");
  });

  it("does not notify when the order was completed by someone else first", async () => {
    mockFind([pendingOrder()]);
    vi.mocked(OrderModel.findOneAndUpdate).mockResolvedValue(null);
    const r = await rechargeSmsService.handleSms(SMS);
    expect(r).toMatchObject({ matched: false, reason: "ALREADY_DONE" });
    expect(notificationService.send).not.toHaveBeenCalled();
  });

  it("ignores the same SMS arriving a second time", async () => {
    vi.mocked(RechargeSmsEventModel.create).mockRejectedValue(Object.assign(new Error("dup"), { code: 11000 }));
    const r = await rechargeSmsService.handleSms(SMS);
    expect(r).toMatchObject({ isRechargeSms: true, duplicate: true, matched: false });
    expect(OrderModel.find).not.toHaveBeenCalled();
  });
});
