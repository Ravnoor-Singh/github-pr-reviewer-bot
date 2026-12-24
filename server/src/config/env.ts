
import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  CLIENT_URL: z.string().url().default("http://localhost:5173"),
  MONGODB_URI: z.string().optional(),
  JWT_SECRET: z.string().min(16).default("dev-only-jwt-secret-change-me-please"),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  COOKIE_SAMESITE: z.enum(["lax", "none", "strict"]).default("lax"),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CALLBACK_URL: z.string().url().default("http://localhost:5000/api/auth/github/callback"),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  PUBLIC_API_URL: z.string().url().default("http://localhost:5000"),
  LLM_PROVIDER: z.enum(["gemini", "anthropic", "openai"]).default("gemini"),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default("gemini-2.0-flash"),
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}
export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
if (isProd && env.JWT_SECRET.startsWith("dev-only")) throw new Error("JWT_SECRET must be set in production");
