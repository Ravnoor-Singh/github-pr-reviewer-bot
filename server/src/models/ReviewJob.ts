
import { Schema, model, Types } from "mongoose";
export interface IReviewJob {
  _id: Types.ObjectId; repositoryId: Types.ObjectId; ownerId: Types.ObjectId;
  reviewRunId: Types.ObjectId | null; prNumber: number; prTitle: string | null;
  headSha: string; baseSha: string | null; trigger: "webhook" | "manual";
  prAction: "opened" | "synchronize" | "reopened" | "push" | "manual";
  status: "queued" | "running" | "succeeded" | "failed" | "dead";
  priority: number; attempts: number; maxAttempts: number; availableAt: Date;
  lockedBy: string | null; lockedAt: Date | null; lockExpiresAt: Date | null;
  heartbeatAt: Date | null;
  dedupeKey: string; lastError: { code: string; message: string; at: Date } | null;
  completedAt: Date | null; isDemo: boolean; createdAt: Date; updatedAt: Date;
}
const schema = new Schema<IReviewJob>({
  repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", required: true },
  ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  reviewRunId: { type: Schema.Types.ObjectId, ref: "ReviewRun", default: null },
  prNumber: { type: Number, required: true }, prTitle: { type: String, default: null },
  headSha: { type: String, required: true }, baseSha: { type: String, default: null },
  trigger: { type: String, enum: ["webhook", "manual"], required: true },
  prAction: { type: String, enum: ["opened", "synchronize", "reopened", "push", "manual"], required: true },
  status: { type: String, enum: ["queued", "running", "succeeded", "failed", "dead"], default: "queued" },
  priority: { type: Number, default: 0 }, attempts: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 3 }, availableAt: { type: Date, default: Date.now },
  lockedBy: { type: String, default: null }, lockedAt: { type: Date, default: null },
  lockExpiresAt: { type: Date, default: null }, heartbeatAt: { type: Date, default: null }, dedupeKey: { type: String, required: true },
  lastError: { type: new Schema({ code: String, message: String, at: Date }, { _id: false }), default: null },
  completedAt: { type: Date, default: null }, isDemo: { type: Boolean, default: false },
}, { timestamps: true, collection: "reviewJobs" });
schema.index({ status: 1, availableAt: 1, priority: -1, createdAt: 1 });
schema.index({ status: 1, lockExpiresAt: 1 });
schema.index({ status: 1, heartbeatAt: 1 });
schema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["queued", "running", "failed"] } } });
schema.index({ repositoryId: 1, prNumber: 1, createdAt: -1 });
// Rerun active-job check (repo + PR + SHA + queued/running).
schema.index({ repositoryId: 1, prNumber: 1, headSha: 1, status: 1 });
schema.index({ ownerId: 1, status: 1, createdAt: -1 });
export const ReviewJob = model<IReviewJob>("ReviewJob", schema);
