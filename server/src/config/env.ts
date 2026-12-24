
import "dotenv/config";
import { z } from "zod";

const urlNoTrailingSlash = (fallback: string) =>
  z.string().url().default(fallback).transform((v) => v.replace(/\/+$/, ""));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  // Single exact origin for the CORS allowlist (never "*": credentials are used).
  CLIENT_URL: urlNoTrailingSlash("http://localhost:5173"),
  // Number of reverse-proxy hops to trust for req.ip / rate limiting.
  // 0 = no proxy (direct exposure); 1 = one load balancer / platform proxy.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  MONGODB_URI: z.string().optional(),
  JWT_SECRET: z.string().min(16).default("dev-only-jwt-secret-change-me-please"),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  COOKIE_SAMESITE: z.enum(["lax", "none", "strict"]).default("lax"),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CALLBACK_URL: z.string().url().default("http://localhost:5000/api/auth/github/callback"),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  PUBLIC_API_URL: urlNoTrailingSlash("http://localhost:5000"),
  LLM_PROVIDER: z.enum(["gemini", "anthropic", "openai"]).default("gemini"),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default("gemini-3.5-flash-lite"),
  // Tried when the primary model returns 404 (retired) or 503 (overloaded).
  LLM_FALLBACK_MODEL: z.string().default("gemini-3.8-flash"),
  // Base backoff before a fallback retry; grows x3 per attempt. 0 in tests.
  LLM_RETRY_DELAY_MS: z.coerce.number().int().min(0).max(60000).default(3000),
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}
export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
if (isProd && (env.JWT_SECRET.startsWith("dev-only") || env.JWT_SECRET.length < 32)) {
  throw new Error("JWT_SECRET must be set to a random value of at least 32 characters in production");
}
if (isProd && env.COOKIE_SAMESITE === "none" && !env.CLIENT_URL.startsWith("https://")) {
  throw new Error("COOKIE_SAMESITE=none requires an https CLIENT_URL in production");
}
