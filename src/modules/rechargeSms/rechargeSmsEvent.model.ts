import { Schema, model, Document, Types } from "mongoose";

export const RechargeSmsMatchStatus = {
  MATCHED: "MATCHED",
  NO_ORDER: "NO_ORDER",
  MULTIPLE_ORDERS: "MULTIPLE_ORDERS",
  ALREADY_DONE: "ALREADY_DONE",
  /** A recharge order has this number but the SMS amount is not amount + bonus */
  AMOUNT_MISMATCH: "AMOUNT_MISMATCH",
} as const;
export type RechargeSmsMatchStatusType =
  (typeof RechargeSmsMatchStatus)[keyof typeof RechargeSmsMatchStatus];

/** A recharge-confirmation SMS from the admin's recharge phone. */
export interface RechargeSmsEventDocument extends Document {
  _id: Types.ObjectId;
  rawSms: string;
  sender?: string;
  phones: string[];
  /** Money amounts (taka) read from the SMS */
  amounts?: number[];
  /** sha256 of the SMS text: the listener may send one SMS by two routes */
  fingerprint: string;
  status?: RechargeSmsMatchStatusType;
  matchedOrderId?: Types.ObjectId;
  createdAt: Date;
}

const rechargeSmsEventSchema = new Schema<RechargeSmsEventDocument>(
  {
    rawSms: { type: String, required: true },
    sender: { type: String },
    phones: { type: [String], default: [] },
    amounts: { type: [Number], default: [] },
    fingerprint: { type: String, required: true, unique: true },
    status: { type: String, enum: Object.values(RechargeSmsMatchStatus) },
    matchedOrderId: { type: Schema.Types.ObjectId, ref: "Order" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

rechargeSmsEventSchema.index({ createdAt: -1 });

export const RechargeSmsEventModel = model<RechargeSmsEventDocument>(
  "RechargeSmsEvent",
  rechargeSmsEventSchema
);
