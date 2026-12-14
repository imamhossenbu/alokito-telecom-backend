import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose, { Types } from "mongoose";
import { orderService } from "./order.service";
import { orderRepository } from "./order.repository";
import { userRepository } from "../users/user.repository";
import { OperatorModel } from "../operators/operator.model";
import { walletRepository } from "../wallets/wallet.repository";
import { walletTransactionRepository } from "../walletTransactions/walletTransaction.repository";
import { verifyPin } from "../../shared/utils/pin";
import { createRechargeBodySchema } from "./order.schema";
import { AppError, NotFoundError } from "../../shared/errors/app-error";

vi.mock("./order.repository");
vi.mock("../users/user.repository");
vi.mock("../operators/operator.repository");
vi.mock("../wallets/wallet.repository");
vi.mock("../walletTransactions/walletTransaction.repository");
vi.mock("../auditLogs/auditLog.service");
vi.mock("../notifications/notification.service");
vi.mock("../../shared/utils/pin", () => ({ verifyPin: vi.fn() }));
vi.mock("../../config/socket", () => ({ broadcastToAdmins: vi.fn() }));
vi.mock("../smsWebhook/smsWebhook.service", () => ({
  smsWebhookService: { notifyAdminsTelegram: vi.fn().mockResolvedValue(undefined) },
}));

const USER_ID = "507f1f77bcf86cd799439012";
const OPERATOR_ID = "507f1f77bcf86cd799439099";

function setup(balanceBdt: number, operatorStatus: string | null = "ACTIVE") {
  vi.spyOn(mongoose, "startSession").mockResolvedValue({
    withTransaction: async (fn: () => Promise<void>) => fn(),
    endSession: vi.fn(),
  } as any);
  vi.mocked(userRepository.findById).mockResolvedValue({ name: "Rahim", phone: "01711111111", pinHash: "h" } as any);
  vi.mocked(verifyPin).mockResolvedValue(true);
  const operator = operatorStatus ? { _id: new Types.ObjectId(OPERATOR_ID), name: "GP", status: operatorStatus } : null;
  const opSession = vi.fn().mockResolvedValue(operator);
  vi.spyOn(OperatorModel, "findById").mockReturnValue({ session: opSession } as any);
  vi.mocked(walletRepository.findByUserId).mockResolvedValue({
    _id: new Types.ObjectId(),
    balance: balanceBdt * 100,
    status: "ACTIVE",
    version: 1,
  } as any);
  vi.mocked(walletRepository.debitBalance).mockResolvedValue({} as any);
  vi.mocked(orderRepository.create).mockImplementation(
    async (data: any) =>
      ({ ...data, _id: new Types.ObjectId(), orderNumber: "ORD-1", orderStatus: data.orderStatus, save: vi.fn() }) as any
  );
  vi.mocked(walletTransactionRepository.create).mockResolvedValue({ _id: new Types.ObjectId() } as any);
  return { opSession };
}

describe("orderService.createRecharge", () => {
  beforeEach(() => vi.clearAllMocks());

  it("debits only the entered amount and stores the bonus separately", async () => {
    const { opSession } = setup(1000);
    const result = await orderService.createRecharge(USER_ID, OPERATOR_ID, "01712345678", 1000, "1234");

    expect(walletRepository.debitBalance).toHaveBeenCalledWith(expect.anything(), 100000, 1, expect.anything());
    expect(orderRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        price: 100000,
        rechargeAmount: 102000,
        bonusAmount: 2000,
        offerType: "RECHARGE",
        userPhone: "01712345678",
      }),
      expect.anything()
    );
    expect(result).toMatchObject({ bonusAmount: 20, rechargeAmount: 1020, remainingWalletBalance: 0 });
    expect(opSession).toHaveBeenCalledTimes(1); // operator read inside the transaction
    expect(walletTransactionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 100000,
        description: "Mobile recharge ৳1000 (+৳20 bonus) to 01712345678",
        metadata: expect.objectContaining({ rechargeAmount: 102000, bonusAmount: 2000 }),
      }),
      expect.anything()
    );
  });

  it("rejects with INSUFFICIENT_BALANCE when one taka short, without debiting", async () => {
    setup(999);
    const err = await orderService
      .createRecharge(USER_ID, OPERATOR_ID, "01712345678", 1000, "1234")
      .catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("INSUFFICIENT_BALANCE");
    expect(err.details).toEqual({ balance: 999, required: 1000, shortfall: 1 });
    expect(walletRepository.debitBalance).not.toHaveBeenCalled();
  });

  it("rejects an unknown operator", async () => {
    setup(1000, null);
    await expect(
      orderService.createRecharge(USER_ID, OPERATOR_ID, "01712345678", 1000, "1234")
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(walletRepository.debitBalance).not.toHaveBeenCalled();
  });

  it("rejects an inactive operator", async () => {
    setup(1000, "INACTIVE");
    const err = await orderService
      .createRecharge(USER_ID, OPERATOR_ID, "01712345678", 1000, "1234")
      .catch((e) => e);
    expect(err.code).toBe("OPERATOR_INACTIVE");
    expect(walletRepository.debitBalance).not.toHaveBeenCalled();
  });

  it("rejects a wrong PIN", async () => {
    setup(1000);
    vi.mocked(verifyPin).mockResolvedValue(false);
    const err = await orderService
      .createRecharge(USER_ID, OPERATOR_ID, "01712345678", 1000, "1234")
      .catch((e) => e);
    expect(err.code).toBe("AUTH_INVALID_CREDENTIALS");
    expect(walletRepository.debitBalance).not.toHaveBeenCalled();
  });
});

describe("createRechargeBodySchema", () => {
  const base = { operatorId: OPERATOR_ID, phone: "01712345678", pin: "1234" };
  it.each([100.5, "100", 19, 50001])("rejects amount %s", (amount) => {
    expect(createRechargeBodySchema.safeParse({ ...base, amount }).success).toBe(false);
  });
  it.each([20, 50000])("accepts amount %s", (amount) => {
    expect(createRechargeBodySchema.safeParse({ ...base, amount }).success).toBe(true);
  });
});

describe("orderService.adminGetOrders offerType filter", () => {
  beforeEach(() => vi.clearAllMocks());

  it("filters by offerType RECHARGE", async () => {
    vi.mocked(orderRepository.findAll).mockResolvedValue({} as any);
    await orderService.adminGetOrders({ offerType: "RECHARGE" }, 1, 20);
    expect(orderRepository.findAll).toHaveBeenCalledWith({ offerType: "RECHARGE" }, 1, 20);
  });

  it("ignores unknown offerType values", async () => {
    vi.mocked(orderRepository.findAll).mockResolvedValue({} as any);
    await orderService.adminGetOrders({ offerType: { $ne: "x" } }, 1, 20);
    expect(orderRepository.findAll).toHaveBeenCalledWith({}, 1, 20);
  });
});
