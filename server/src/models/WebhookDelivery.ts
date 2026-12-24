
import { Schema, model, Types } from "mongoose";
export interface IWebhookDelivery {
  _id: Types.ObjectId; deliveryId: string; event: string; action: string | null;
  githubRepoId: number | null; repositoryId: Types.ObjectId | null; prNumber: number | null;
  headSha: string | null; payloadHash: string; signatureValid: boolean;
  status: "received" | "processed" | "ignored" | "duplicate" | "failed";
  ignoreReason: string | null; jobId: Types.ObjectId | null;
  error: { code: string; message: string } | null;
  receivedAt: Date; processedAt: Date | null; expiresAt: Date; createdAt: Date; updatedAt: Date;
}
const schema = new Schema<IWebhookDelivery>({
  deliveryId: { type: String, required: true, unique: true }, event: { type: String, required: true },
  action: { type: String, default: null }, githubRepoId: { type: Number, default: null },
  repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", default: null },
  prNumber: { type: Number, default: null }, headSha: { type: String, default: null },
  payloadHash: { type: String, required: true }, signatureValid: { type: Boolean, default: true },
  status: { type: String, enum: ["received", "processed", "ignored", "duplicate", "failed"], default: "received" },
  ignoreReason: { type: String, default: null },
  jobId: { type: Schema.Types.ObjectId, ref: "ReviewJob", default: null },
  error: { type: new Schema({ code: String, message: String }, { _id: false }), default: null },
  receivedAt: { type: Date, default: Date.now }, processedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true, default: () => new Date(Date.now() + 30 * 864e5) },
}, { timestamps: true, collection: "webhookDeliveries" });
schema.index({ repositoryId: 1, receivedAt: -1 });
schema.index({ status: 1, receivedAt: -1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const WebhookDelivery = model<IWebhookDelivery>("WebhookDelivery", schema);
