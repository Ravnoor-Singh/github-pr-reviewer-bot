
import { Schema, model, Types } from "mongoose";
export interface IReviewRun {
  _id: Types.ObjectId; repositoryId: Types.ObjectId; ownerId: Types.ObjectId; jobId: Types.ObjectId;
  repoFullName: string; prNumber: number; prTitle: string; prAuthorLogin: string; prUrl: string;
  baseRef: string; headRef: string; headSha: string; trigger: "webhook" | "manual";
  status: "pending" | "running" | "completed" | "failed" | "skipped"; skipReason: string | null;
  summary: string | null; changelog: string | null; riskScore: number | null; diff: string | null;
  counts: { critical: number; warning: number; suggestion: number; total: number };
  filesReviewed: number; filesSkipped: number; additions: number; deletions: number;
  llmProvider: "gemini" | "anthropic" | "openai" | null; llmModel: string | null;
  promptVersion: string | null; cacheHits: number; cacheMisses: number; tokensSaved: number;
  tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  githubReviewId: number | null; error: { code: string; message: string } | null;
  startedAt: Date | null; completedAt: Date | null; durationMs: number | null;
  isDemo: boolean; createdAt: Date; updatedAt: Date;
}
const schema = new Schema<IReviewRun>({
  repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", required: true },
  ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  jobId: { type: Schema.Types.ObjectId, ref: "ReviewJob", required: true },
  repoFullName: { type: String, default: "" }, prNumber: { type: Number, required: true },
  prTitle: { type: String, required: true }, prAuthorLogin: { type: String, required: true },
  prUrl: { type: String, required: true }, baseRef: { type: String, required: true },
  headRef: { type: String, required: true }, headSha: { type: String, required: true },
  trigger: { type: String, enum: ["webhook", "manual"], required: true },
  status: { type: String, enum: ["pending", "running", "completed", "failed", "skipped"], default: "pending" },
  skipReason: { type: String, default: null }, summary: { type: String, default: null },
  changelog: { type: String, default: null }, riskScore: { type: Number, default: null, min: 0, max: 100 },
  diff: { type: String, default: null },
  counts: { type: new Schema({ critical: { type: Number, default: 0 }, warning: { type: Number, default: 0 },
    suggestion: { type: Number, default: 0 }, total: { type: Number, default: 0 } }, { _id: false }), default: () => ({}) },
  filesReviewed: { type: Number, default: 0 }, filesSkipped: { type: Number, default: 0 },
  additions: { type: Number, default: 0 }, deletions: { type: Number, default: 0 },
  llmProvider: { type: String, enum: ["gemini", "anthropic", "openai", null], default: null },
  llmModel: { type: String, default: null }, promptVersion: { type: String, default: null },
  cacheHits: { type: Number, default: 0 }, cacheMisses: { type: Number, default: 0 },
  tokensSaved: { type: Number, default: 0 },
  tokenUsage: { type: new Schema({ promptTokens: Number, completionTokens: Number, totalTokens: Number }, { _id: false }), default: null },
  githubReviewId: { type: Number, default: null },
  error: { type: new Schema({ code: String, message: String }, { _id: false }), default: null },
  startedAt: { type: Date, default: null }, completedAt: { type: Date, default: null },
  durationMs: { type: Number, default: null }, isDemo: { type: Boolean, default: false },
}, { timestamps: true, collection: "reviewRuns" });
schema.index({ ownerId: 1, createdAt: -1 });
schema.index({ repositoryId: 1, prNumber: 1, createdAt: -1 });
schema.index({ ownerId: 1, status: 1, createdAt: -1 });
schema.index({ jobId: 1 }, { unique: true });
schema.index({ isDemo: 1, createdAt: -1 });
// Analytics aggregation match (owner/demo + completed), list severity filter.
schema.index({ ownerId: 1, isDemo: 1, status: 1, createdAt: -1 });
schema.index({ isDemo: 1, status: 1, createdAt: -1 });
export const ReviewRun = model<IReviewRun>("ReviewRun", schema);
