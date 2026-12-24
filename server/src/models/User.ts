
import { Schema, model, Types } from "mongoose";
export interface ITokenEnvelope { ciphertext: string; iv: string; authTag: string; keyVersion: number; }
export interface IUser {
  _id: Types.ObjectId; githubId: number; githubLogin: string; displayName: string | null;
  email: string | null; avatarUrl: string | null; githubAccessToken: ITokenEnvelope | null;
  githubScopes: string[]; role: "user" | "demo"; isDemo: boolean; lastLoginAt: Date | null;
  // BYOK: user's own LLM key, AES-256-GCM encrypted, never selected by default.
  llmProvider: "gemini" | "anthropic" | "openai" | null; llmModel: string | null;
  llmApiKey: ITokenEnvelope | null; llmKeyLast4: string | null; llmKeyUpdatedAt: Date | null;
  createdAt: Date; updatedAt: Date;
}
const tokenSchema = new Schema<ITokenEnvelope>({
  ciphertext: { type: String, required: true }, iv: { type: String, required: true },
  authTag: { type: String, required: true }, keyVersion: { type: Number, required: true, default: 1 },
}, { _id: false });
const schema = new Schema<IUser>({
  githubId: { type: Number, required: true, unique: true },
  githubLogin: { type: String, required: true },
  displayName: { type: String, default: null }, email: { type: String, default: null, lowercase: true, trim: true },
  avatarUrl: { type: String, default: null },
  githubAccessToken: { type: tokenSchema, default: null, select: false },
  githubScopes: { type: [String], default: [] },
  role: { type: String, enum: ["user", "demo"], default: "user" },
  isDemo: { type: Boolean, default: false }, lastLoginAt: { type: Date, default: null },
  llmProvider: { type: String, enum: ["gemini", "anthropic", "openai", null], default: null },
  llmModel: { type: String, default: null, maxlength: 200 },
  llmApiKey: { type: tokenSchema, default: null, select: false },
  llmKeyLast4: { type: String, default: null, maxlength: 4 },
  llmKeyUpdatedAt: { type: Date, default: null },
}, { timestamps: true, collection: "users" });
schema.index({ email: 1 }, { sparse: true });
schema.index({ isDemo: 1 }, { partialFilterExpression: { isDemo: true } });
export const User = model<IUser>("User", schema);
