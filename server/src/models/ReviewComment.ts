
import { Schema, model, Types } from "mongoose";
import type { Severity } from "./Repository";
export interface IReviewComment {
  _id: Types.ObjectId; reviewRunId: Types.ObjectId; repositoryId: Types.ObjectId; ownerId: Types.ObjectId;
  filePath: string; line: number; startLine: number | null; side: "LEFT" | "RIGHT";
  severity: Severity; category: string; title: string; body: string; suggestion: string | null;
  confidence: number | null; githubCommentId: number | null; isPosted: boolean; isDemo: boolean;
  fixStatus: "none" | "previewed" | "applied" | "failed";
  fixCommitSha: string | null; fixedAt: Date | null;
  createdAt: Date; updatedAt: Date;
}
const schema = new Schema<IReviewComment>({
  reviewRunId: { type: Schema.Types.ObjectId, ref: "ReviewRun", required: true },
  repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", required: true },
  ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  filePath: { type: String, required: true }, line: { type: Number, required: true },
  startLine: { type: Number, default: null }, side: { type: String, enum: ["LEFT", "RIGHT"], default: "RIGHT" },
  severity: { type: String, enum: ["critical", "warning", "suggestion"], required: true },
  category: { type: String, enum: ["bug", "security", "performance", "correctness", "style", "maintainability", "testing", "documentation"], required: true },
  title: { type: String, required: true }, body: { type: String, required: true },
  suggestion: { type: String, default: null }, confidence: { type: Number, default: null, min: 0, max: 1 },
  githubCommentId: { type: Number, default: null }, isPosted: { type: Boolean, default: false },
  isDemo: { type: Boolean, default: false },
  // Auto-fix lifecycle: none -> previewed -> applied (or failed on commit error).
  fixStatus: { type: String, enum: ["none", "previewed", "applied", "failed"], default: "none" },
  fixCommitSha: { type: String, default: null }, fixedAt: { type: Date, default: null },
}, { timestamps: true, collection: "reviewComments" });
schema.index({ reviewRunId: 1, severity: 1, filePath: 1, line: 1 });
schema.index({ reviewRunId: 1, filePath: 1, line: 1 }); // detail view sort
schema.index({ ownerId: 1, severity: 1, createdAt: -1 });
schema.index({ repositoryId: 1, severity: 1, createdAt: -1 });
export const ReviewComment = model<IReviewComment>("ReviewComment", schema);
