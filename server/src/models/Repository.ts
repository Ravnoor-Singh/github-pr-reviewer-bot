
import { Schema, model, Types } from "mongoose";
export type Severity = "critical" | "warning" | "suggestion";
export interface IRepoRules {
  autoReview: boolean; postSummaryComment: boolean; postInlineComments: boolean;
  enabledSeverities: Severity[]; ignorePaths: string[]; maxFilesPerReview: number;
  customInstructions: string | null; fallbackRules: string | null;
}
export interface IRepository {
  _id: Types.ObjectId; ownerId: Types.ObjectId; githubRepoId: number; ownerLogin: string;
  name: string; fullName: string; isPrivate: boolean; defaultBranch: string; htmlUrl: string;
  isConnected: boolean; reviewEnabled: boolean; webhookId: number | null;
  webhookStatus: "unknown" | "active" | "missing" | "error"; lastWebhookAt: Date | null;
  lastSyncedAt: Date | null; disconnectedAt: Date | null; rules: IRepoRules;
  stats: { totalRuns: number; completedRuns: number; totalComments: number; criticalCount: number; lastRunAt: Date | null };
  isDemo: boolean; createdAt: Date; updatedAt: Date;
}
const rulesSchema = new Schema<IRepoRules>({
  autoReview: { type: Boolean, default: true }, postSummaryComment: { type: Boolean, default: true },
  postInlineComments: { type: Boolean, default: true },
  enabledSeverities: { type: [String], enum: ["critical", "warning", "suggestion"], default: ["critical", "warning", "suggestion"] },
  ignorePaths: { type: [String], default: [] },
  maxFilesPerReview: { type: Number, default: 50, min: 1, max: 200 },
  customInstructions: { type: String, default: null }, fallbackRules: { type: String, default: null },
}, { _id: false });
const schema = new Schema<IRepository>({
  ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  githubRepoId: { type: Number, required: true }, ownerLogin: { type: String, required: true },
  name: { type: String, required: true }, fullName: { type: String, required: true },
  isPrivate: { type: Boolean, default: false }, defaultBranch: { type: String, default: "main" },
  htmlUrl: { type: String, required: true }, isConnected: { type: Boolean, default: true },
  reviewEnabled: { type: Boolean, default: true }, webhookId: { type: Number, default: null },
  webhookStatus: { type: String, enum: ["unknown", "active", "missing", "error"], default: "unknown" },
  lastWebhookAt: { type: Date, default: null }, lastSyncedAt: { type: Date, default: null },
  disconnectedAt: { type: Date, default: null }, rules: { type: rulesSchema, default: () => ({}) },
  stats: { type: new Schema({ totalRuns: { type: Number, default: 0 }, completedRuns: { type: Number, default: 0 },
    totalComments: { type: Number, default: 0 }, criticalCount: { type: Number, default: 0 },
    lastRunAt: { type: Date, default: null } }, { _id: false }), default: () => ({}) },
  isDemo: { type: Boolean, default: false },
}, { timestamps: true, collection: "repositories" });
schema.index({ ownerId: 1, githubRepoId: 1 }, { unique: true });
schema.index({ ownerId: 1, isConnected: 1, updatedAt: -1 });
schema.index({ githubRepoId: 1, isConnected: 1 });
// Webhook fan-out match and demo list sort.
schema.index({ githubRepoId: 1, isConnected: 1, reviewEnabled: 1, isDemo: 1 });
schema.index({ isDemo: 1, updatedAt: -1 });
export const Repository = model<IRepository>("Repository", schema);
