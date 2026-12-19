import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { accountDeletionService } from "./accountDeletion.service";
import { userRepository } from "./user.repository";
import { UserModel } from "./user.model";
import { UserIdentityModel } from "../identities/identity.model";
import { OrderModel } from "../orders/order.model";
import { TopUpModel } from "../topups/topup.model";
import { WalletModel } from "../wallets/wallet.model";
import { NotificationModel } from "../notifications/notification.model";
import { TrustedDeviceModel } from "../auth/trustedDevice.model";
import { AuthSessionModel } from "../auth/authSession.model";
import { storageProvider } from "../../integrations/storage/cloudinary.provider";
import { verifyPin } from "../../shared/utils/pin";

vi.mock("./user.repository");
vi.mock("./user.model");
vi.mock("../identities/identity.model");
vi.mock("../orders/order.model");
vi.mock("../topups/topup.model");
vi.mock("../wallets/wallet.model");
vi.mock("../notifications/notification.model");
vi.mock("../auth/trustedDevice.model");
vi.mock("../auth/authSession.model");
vi.mock("../../integrations/storage/cloudinary.provider", () => ({
  storageProvider: { deleteAsset: vi.fn() },
}));
vi.mock("../../shared/utils/pin", () => ({
  verifyPin: vi.fn(),
  hashPin: vi.fn(async () => "random-hash"),
}));
vi.mock("../../config/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const userId = new Types.ObjectId();
const user = {
  _id: userId,
  pinHash: "hash",
  accountStatus: "ACTIVE",
  profileImagePublicId: "drive-offer/profile/abc",
};

function noPending() {
  vi.mocked(OrderModel.countDocuments).mockResolvedValue(0 as any);
  vi.mocked(TopUpModel.countDocuments).mockResolvedValue(0 as any);
}

describe("accountDeletionService.deleteOwnAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userRepository.findById).mockResolvedValue(user as any);
    vi.mocked(verifyPin).mockResolvedValue(true);
    vi.mocked(UserIdentityModel.findOne).mockResolvedValue({
      nidFrontImagePublicId: "nid/front",
      nidBackImagePublicId: "nid/back",
    } as any);
    noPending();
  });

  it("refuses a wrong PIN and changes nothing", async () => {
    vi.mocked(verifyPin).mockResolvedValue(false);
    await expect(accountDeletionService.deleteOwnAccount(userId.toString(), "0000")).rejects.toMatchObject({
      code: "AUTH_INVALID_CREDENTIALS",
    });
    expect(UserModel.updateOne).not.toHaveBeenCalled();
  });

  it("counts only open orders and top-ups, by their real status fields", async () => {
    await accountDeletionService.deleteOwnAccount(userId.toString(), "1234");
    expect(OrderModel.countDocuments).toHaveBeenCalledWith({
      userId,
      orderStatus: { $in: ["ACTIVATION_PENDING", "PROCESSING", "REFUND_PENDING"] },
    });
    expect(TopUpModel.countDocuments).toHaveBeenCalledWith({
      userId,
      status: { $in: ["PENDING", "VERIFYING"] },
    });
  });

  it("refuses while an order or top-up is still pending", async () => {
    vi.mocked(OrderModel.countDocuments).mockResolvedValue(1 as any);
    await expect(accountDeletionService.deleteOwnAccount(userId.toString(), "1234")).rejects.toMatchObject({
      code: "ACCOUNT_HAS_PENDING_ACTIVITY",
    });
    expect(UserModel.updateOne).not.toHaveBeenCalled();

    noPending();
    vi.mocked(TopUpModel.countDocuments).mockResolvedValue(2 as any);
    await expect(accountDeletionService.deleteOwnAccount(userId.toString(), "1234")).rejects.toMatchObject({
      code: "ACCOUNT_HAS_PENDING_ACTIVITY",
    });
    expect(UserModel.updateOne).not.toHaveBeenCalled();
  });

  it("erases personal data, frees phone and email, and keeps financial records", async () => {
    await accountDeletionService.deleteOwnAccount(userId.toString(), "1234");

    const [filter, update] = vi.mocked(UserModel.updateOne).mock.calls[0] as any;
    expect(filter).toEqual({ _id: userId });
    expect(update.$set).toMatchObject({
      name: "Deleted account",
      email: `deleted-${userId}@deleted.invalid`,
      emailNormalized: `deleted-${userId}@deleted.invalid`,
      phone: `deleted-${userId}`,
      pinHash: "random-hash",
      accountStatus: "DELETED",
    });
    expect(update.$set.deletedAt).toBeInstanceOf(Date);
    expect(Object.keys(update.$unset)).toEqual(
      expect.arrayContaining(["pinCode", "profileImageUrl", "profileImagePublicId", "district", "address", "deletedBy"]),
    );

    expect(UserIdentityModel.deleteOne).toHaveBeenCalledWith({ userId });
    expect(NotificationModel.deleteMany).toHaveBeenCalledWith({ userId });
    expect(TrustedDeviceModel.deleteMany).toHaveBeenCalledWith({ userId });
    expect(AuthSessionModel.deleteMany).toHaveBeenCalledWith({ userId });
    expect(WalletModel.updateOne).toHaveBeenCalledWith({ userId }, { $set: { status: "BLOCKED" } });
    // Orders, top-ups and wallet transactions are never touched.
    expect(OrderModel.deleteMany).not.toHaveBeenCalled();
    expect(TopUpModel.deleteMany).not.toHaveBeenCalled();

    expect(vi.mocked(storageProvider.deleteAsset).mock.calls.map((c) => c[0])).toEqual([
      "drive-offer/profile/abc",
      "nid/front",
      "nid/back",
    ]);
  });

  it("still deletes the account when an image cannot be removed", async () => {
    vi.mocked(storageProvider.deleteAsset).mockRejectedValue(new Error("cloudinary down"));
    await expect(accountDeletionService.deleteOwnAccount(userId.toString(), "1234")).resolves.toBeUndefined();
    expect(UserModel.updateOne).toHaveBeenCalled();
  });

  it("treats an already deleted account as not found", async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ ...user, accountStatus: "DELETED" } as any);
    await expect(accountDeletionService.deleteOwnAccount(userId.toString(), "1234")).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
    });
  });
});
