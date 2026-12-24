
import { Request, Response } from "express";
import { env } from "../config/env";
import { User } from "../models/User";
import { encryptToken, decryptToken } from "../utils/crypto";
import { testLlmConnection, LlmHttpError, type LlmConfig, type LlmProvider } from "../services/aiReviewer";
import { ApiError, unauthorized } from "../utils/errors";
import { logger } from "../utils/logger";

/**
 * BYOK settings. The user's API key is stored AES-256-GCM encrypted
 * (llmApiKey, select:false) and is NEVER returned to the client — only a
 * masked status (hasKey + last 4). It is decrypted only in the worker and
 * for the explicit test-connection call, and never logged.
 */
function statusPayload(user: {
  llmProvider?: string | null; llmModel?: string | null;
  llmKeyLast4?: string | null; llmKeyUpdatedAt?: Date | null;
} | null) {
  const hasKey = Boolean(user?.llmKeyLast4);
  return {
    provider: user?.llmProvider ?? null,
    model: user?.llmModel ?? null,
    hasKey,
    keyMasked: hasKey ? `••••${user!.llmKeyLast4}` : null,
    keyUpdatedAt: user?.llmKeyUpdatedAt ?? null,
    usingOwnKey: hasKey,
    serverFallbackAvailable: Boolean(env.LLM_API_KEY),
    defaults: { provider: env.LLM_PROVIDER, model: env.LLM_MODEL, fallbackModel: env.LLM_FALLBACK_MODEL },
  };
}

export async function getLlmSettings(req: Request, res: Response): Promise<void> {
  if (!req.user) throw unauthorized();
  if (req.user.isDemo) { res.json({ data: statusPayload(null) }); return; }
  const user = await User.findById(req.user.id)
    .select("llmProvider llmModel llmKeyLast4 llmKeyUpdatedAt").lean();
  if (!user) throw unauthorized("User no longer exists");
  res.json({ data: statusPayload(user) });
}

export async function saveLlmSettings(req: Request, res: Response): Promise<void> {
  if (!req.user) throw unauthorized();
  const { provider, model, apiKey } = req.body as
    { provider: LlmProvider; model: string; apiKey?: string };
  const existing = await User.findById(req.user.id).select("llmKeyLast4").lean();
  if (!existing) throw unauthorized("User no longer exists");
  if (!apiKey && !existing.llmKeyLast4) {
    throw new ApiError(400, "API_KEY_REQUIRED", "Paste your API key to enable bring-your-own-key reviews");
  }
  if (apiKey && !env.TOKEN_ENCRYPTION_KEY) {
    throw new ApiError(503, "NOT_CONFIGURED", "TOKEN_ENCRYPTION_KEY is not configured on the server");
  }
  const update: Record<string, unknown> = { llmProvider: provider, llmModel: model };
  if (apiKey) {
    update.llmApiKey = encryptToken(apiKey);
    update.llmKeyLast4 = apiKey.slice(-4);
    update.llmKeyUpdatedAt = new Date();
  }
  const user = await User.findByIdAndUpdate(req.user.id, { $set: update }, { new: true })
    .select("llmProvider llmModel llmKeyLast4 llmKeyUpdatedAt").lean();
  logger.info("BYOK settings saved", { userId: req.user.id, provider, model, keyRotated: Boolean(apiKey) });
  res.json({ data: statusPayload(user) });
}

export async function deleteLlmKey(req: Request, res: Response): Promise<void> {
  if (!req.user) throw unauthorized();
  const user = await User.findByIdAndUpdate(req.user.id, { $set: {
    llmProvider: null, llmModel: null, llmApiKey: null, llmKeyLast4: null, llmKeyUpdatedAt: null,
  } }, { new: true }).select("llmProvider llmModel llmKeyLast4 llmKeyUpdatedAt").lean();
  if (!user) throw unauthorized("User no longer exists");
  logger.info("BYOK key removed", { userId: req.user.id });
  res.json({ data: statusPayload(user) });
}

export async function testLlmSettings(req: Request, res: Response): Promise<void> {
  if (!req.user) throw unauthorized();
  const body = (req.body ?? {}) as { provider?: LlmProvider; model?: string; apiKey?: string };
  let config: LlmConfig;
  if (body.apiKey) {
    config = { provider: body.provider ?? env.LLM_PROVIDER,
      model: body.model ?? env.LLM_MODEL, apiKey: body.apiKey,
      fallbackModel: (body.provider ?? env.LLM_PROVIDER) === "gemini" ? env.LLM_FALLBACK_MODEL : null };
  } else {
    const user = await User.findById(req.user.id)
      .select("+llmApiKey llmProvider llmModel").lean();
    if (!user?.llmApiKey || !user.llmProvider || !user.llmModel) {
      throw new ApiError(400, "API_KEY_REQUIRED", "Save an API key first, or paste one to test it");
    }
    config = { provider: user.llmProvider, model: body.model ?? user.llmModel,
      apiKey: decryptToken(user.llmApiKey),
      fallbackModel: user.llmProvider === "gemini" ? env.LLM_FALLBACK_MODEL : null };
  }
  try {
    const result = await testLlmConnection(config);
    res.json({ data: { ok: true, provider: result.provider, model: result.model } });
  } catch (err) {
    // Generic, key-free failure: status only, never the provider body.
    const status = err instanceof LlmHttpError ? err.status : null;
    logger.warn("BYOK test connection failed", { userId: req.user.id, provider: config.provider, status });
    throw new ApiError(502, "LLM_TEST_FAILED",
      status ? `Provider rejected the test call (HTTP ${status}). Check the key and model name.`
             : "Could not reach the provider. Check the key and model name.");
  }
}
