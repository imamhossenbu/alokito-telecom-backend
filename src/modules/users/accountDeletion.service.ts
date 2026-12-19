import { randomBytes } from "crypto";
import { Types } from "mongoose";
import { userRepository } from "./user.repository";
import { UserModel } from "./user.model";
import { UserIdentityModel } from "../identities/identity.model";
import { OrderModel } from "../orders/order.model";
import { TopUpModel, TopUpStatus } from "../topups/topup.model";
import { WalletModel, WalletStatus } from "../wallets/wallet.model";
import { NotificationModel } from "../notifications/notification.model";
import { TrustedDeviceModel } from "../auth/trustedDevice.model";
import { AuthSessionModel } from "../auth/authSession.model";
import { storageProvider } from "../../integrations/storage/cloudinary.provider";
import { AccountStatus, OrderStatus } from "../../shared/enums";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors/app-error";
import { hashPin, verifyPin } from "../../shared/utils/pin";
import { logger } from "../../config/logger";

const OPEN_ORDER_STATUSES = [OrderStatus.ACTIVATION_PENDING, OrderStatus.PROCESSING, OrderStatus.REFUND_PENDING];
const OPEN_TOPUP_STATUSES = [TopUpStatus.PENDING, TopUpStatus.VERIFYING];

/**
 * A customer deleting their own account. Unlike the admin soft delete, this
 * erases personal data: profile, NID record and images, notifications,
 * devices and sessions. Orders, top-ups, wallet and wallet transactions are
 * kept for accounting; once the user record is anonymised they no longer
 * carry the person's name or email (orders keep the recipient number and
 * top-ups the sender number, as part of the transaction). The phone and
 * email are freed, so the same person can register again later.
 */
export const accountDeletionService = {
  async deleteOwnAccount(userIdStr: string, pin: string): Promise<void> {
    const userId = new Types.ObjectId(userIdStr);
    const user = await userRepository.findById(userId, true);
    if (!user || user.accountStatus === AccountStatus.DELETED) {
      throw new NotFoundError("USER_NOT_FOUND", "User not found");
    }

    if (!(await verifyPin(user.pinHash, pin))) {
      throw new AppError("AUTH_INVALID_CREDENTIALS", "আপনার পিন সঠিক নয়।", 401);
    }

    const [openOrders, openTopUps] = await Promise.all([
      OrderModel.countDocuments({ userId, orderStatus: { $in: OPEN_ORDER_STATUSES } }),
      TopUpModel.countDocuments({ userId, status: { $in: OPEN_TOPUP_STATUSES } }),
    ]);
    if (openOrders > 0 || openTopUps > 0) {
      throw new ConflictError(
        "ACCOUNT_HAS_PENDING_ACTIVITY",
        "আপনার একটি অর্ডার বা অ্যাড মানি এখনো চলমান। সেটা শেষ হলে আবার চেষ্টা করুন।",
        { openOrders, openTopUps },
      );
    }

    const identity = await UserIdentityModel.findOne({ userId });
    const imageIds = [
      user.profileImagePublicId,
      identity?.nidFrontImagePublicId,
      identity?.nidBackImagePublicId,
    ].filter((id): id is string => Boolean(id));

    const placeholder = `deleted-${userId}`;
    await UserModel.updateOne(
      { _id: userId },
      {
        $set: {
          name: "Deleted account",
          email: `${placeholder}@deleted.invalid`,
          emailNormalized: `${placeholder}@deleted.invalid`,
          phone: placeholder,
          // Nobody knows this PIN, so the old (long-lived) access token can no
          // longer place orders, which all require the PIN.
          pinHash: await hashPin(randomBytes(24).toString("hex")),
          accountStatus: AccountStatus.DELETED,
          deletedAt: new Date(),
          mustChangePin: false,
        },
        $unset: {
          pinCode: 1,
          profileImageUrl: 1,
          profileImagePublicId: 1,
          district: 1,
          address: 1,
          emailVerifiedAt: 1,
          deletedBy: 1,
        },
      },
    );

    await Promise.all([
      UserIdentityModel.deleteOne({ userId }),
      NotificationModel.deleteMany({ userId }),
      TrustedDeviceModel.deleteMany({ userId }),
      AuthSessionModel.deleteMany({ userId }),
      WalletModel.updateOne({ userId }, { $set: { status: WalletStatus.BLOCKED } }),
    ]);

    // Images last and best-effort: the account is already gone, a leftover
    // file must not turn the request into an error.
    for (const publicId of imageIds) {
      try {
        await storageProvider.deleteAsset(publicId);
      } catch (err) {
        logger.warn({ err, publicId, userId: userIdStr }, "Could not delete image of deleted account");
      }
    }

    logger.info({ userId: userIdStr, images: imageIds.length }, "Customer deleted own account");
  },
};
