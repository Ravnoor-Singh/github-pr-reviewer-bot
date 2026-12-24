
import { Schema, model, Types } from "mongoose";
export interface IDiffCache {
  _id: Types.ObjectId; cacheKey: string; diffHash: string; filePath: string | null;
  llmProvider: string; llmModel: string; promptVersion: string;
  result: { summary: string; riskScore: number; changelogEntry: string; comments: unknown[] };
  hitCount: number; lastHitAt: Date | null; promptTokens: number;
  expiresAt: Date; createdAt: Date; updatedAt: Date;
}
const schema = new Schema<IDiffCache>({
  cacheKey: { type: String, required: true, unique: true }, diffHash: { type: String, required: true },
  filePath: { type: String, default: null }, llmProvider: { type: String, required: true },
  llmModel: { type: String, required: true }, promptVersion: { type: String, required: true },
  result: { type: Schema.Types.Mixed, required: true },
  hitCount: { type: Number, default: 0 }, lastHitAt: { type: Date, default: null },
  // Prompt tokens spent on the original miss; a hit saves exactly this many.
  promptTokens: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, default: () => new Date(Date.now() + 30 * 864e5) },
}, { timestamps: true, collection: "diffCache" });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ diffHash: 1 });
export const DiffCache = model<IDiffCache>("DiffCache", schema);
