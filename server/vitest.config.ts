import { defineConfig } from "vitest/config";

// Test-only environment: no secrets, no Mongo, no network required.
// `test.env` is applied before test files import src/config/env, and
// dotenv does not override variables that are already set, so a local
// server/.env cannot leak real credentials into the suite.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    env: {
      NODE_ENV: "test",
      JWT_SECRET: "test-only-jwt-secret-not-for-production",
      GITHUB_WEBHOOK_SECRET: "test-only-webhook-secret",
      // 32 bytes of 0x07, base64 — deterministic AES-256 test key.
      TOKEN_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      LLM_PROVIDER: "gemini",
      LLM_MODEL: "test-model",
      LLM_FALLBACK_MODEL: "test-fallback-model",
      LLM_RETRY_DELAY_MS: "0",
      LLM_API_KEY: "test-only-llm-key",
      CLIENT_URL: "http://localhost:5173",
    },
  },
});
