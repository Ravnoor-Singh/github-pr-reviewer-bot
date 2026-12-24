
import { Request, Response } from "express";
import { env } from "../config/env";
import { verifyWebhookSignature, sha256Hex } from "../utils/crypto";
import { WebhookDelivery, IWebhookDelivery } from "../models/WebhookDelivery";
import { Repository } from "../models/Repository";
import { ReviewJob } from "../models/ReviewJob";
import { webhookPrPayload, webhookPushPayload } from "../validators/schemas";
import { logger } from "../utils/logger";

const STALE_RECEIVED_MS = 10 * 60 * 1000;
const MAX_REPOS_PER_DELIVERY = 100;

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number } | null)?.code === 11000;
}

/**
 * Atomically claim a delivery id (unique index = replay/dedupe guard).
 * Returns null for a true duplicate. A delivery previously marked failed, or
 * stuck in "received" (process died mid-handling), is reclaimed so GitHub's
 * redelivery can still enqueue the review instead of being deduped away.
 */
async function claimDelivery(deliveryId: string, event: string,
  action: string | null, payloadHash: string): Promise<IWebhookDelivery | null> {
  const doc = { deliveryId, event, action, payloadHash, signatureValid: true, status: "received" as const };
  try {
    return await WebhookDelivery.create(doc);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
  const existing = await WebhookDelivery.findOne({ deliveryId }).lean();
  if (!existing) return null;
  const reclaimable = existing.status === "failed" ||
    (existing.status === "received" && Date.now() - existing.receivedAt.getTime() > STALE_RECEIVED_MS);
  if (!reclaimable) return null;
  const deleted = await WebhookDelivery.deleteOne({ _id: existing._id, status: existing.status });
  if (deleted.deletedCount !== 1) return null; // another redelivery reclaimed it first
  try {
    return await WebhookDelivery.create(doc);
  } catch (err) {
    if (isDuplicateKey(err)) return null;
    throw err;
  }
}

export async function githubWebhook(req: Request, res: Response): Promise<void> {
  if (!env.GITHUB_WEBHOOK_SECRET) {
    res.status(503).json({ error: "Webhook secret not configured", code: "NOT_CONFIGURED" }); return;
  }
  const raw = req.body as unknown;
  if (!Buffer.isBuffer(raw) || raw.length === 0) {
    res.status(400).json({ error: "Empty webhook body", code: "BAD_REQUEST" }); return;
  }
  // HMAC over the exact raw bytes, constant-time compared (see crypto util).
  if (!verifyWebhookSignature(raw, req.header("x-hub-signature-256"), env.GITHUB_WEBHOOK_SECRET)) {
    res.status(401).json({ error: "Invalid signature", code: "INVALID_SIGNATURE" }); return;
  }
  const deliveryHeader = req.header("x-github-delivery");
  const deliveryId = deliveryHeader && /^[A-Za-z0-9-]{1,128}$/.test(deliveryHeader)
    ? deliveryHeader : sha256Hex(raw);
  const eventHeader = req.header("x-github-event") ?? "unknown";
  const event = /^[a-z_]{1,64}$/.test(eventHeader) ? eventHeader : "unknown";
  let payload: Record<string, unknown>;
  try {
    const parsedJson: unknown = JSON.parse(raw.toString("utf8"));
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) throw new Error("not an object");
    payload = parsedJson as Record<string, unknown>;
  } catch { res.status(400).json({ error: "Invalid JSON", code: "BAD_REQUEST" }); return; }

  const delivery = await claimDelivery(deliveryId, event,
    typeof payload["action"] === "string" ? payload["action"].slice(0, 50) : null, sha256Hex(raw));
  if (!delivery) { res.status(202).json({ data: { duplicate: true } }); return; }

  try {
    await processDelivery(delivery, event, payload, res);
  } catch (err) {
    // Mark failed so a redelivery of the same id is reclaimed, not deduped.
    await WebhookDelivery.updateOne({ _id: delivery._id }, { $set: {
      status: "failed", processedAt: new Date(),
      error: { code: "PROCESSING_FAILED", message: "Webhook processing failed" } } }).catch(() => undefined);
    throw err;
  }
}

async function processDelivery(delivery: IWebhookDelivery, event: string,
  payload: Record<string, unknown>, res: Response): Promise<void> {
  const ignore = async (reason: string): Promise<void> => {
    await WebhookDelivery.updateOne({ _id: delivery._id },
      { $set: { status: "ignored", ignoreReason: reason, processedAt: new Date() } });
    res.status(202).json({ data: { ignored: reason } });
  };

  if (event === "ping") return ignore("ping");
  let githubRepoId: number, prNumber: number, headSha: string, baseSha: string | null,
    prTitle: string | null, prAction: "opened" | "synchronize" | "reopened" | "push";
  if (event === "pull_request") {
    const parsed = webhookPrPayload.safeParse(payload);
    if (!parsed.success) return ignore("invalid_payload");
    if (!["opened", "synchronize", "reopened"].includes(parsed.data.action)) return ignore("unsupported_action");
    githubRepoId = parsed.data.repository.id; prNumber = parsed.data.pull_request.number;
    headSha = parsed.data.pull_request.head.sha; baseSha = parsed.data.pull_request.base.sha;
    prTitle = parsed.data.pull_request.title;
    prAction = parsed.data.action as typeof prAction;
  } else if (event === "push") {
    const parsed = webhookPushPayload.safeParse(payload);
    if (!parsed.success || /^0+$/.test(parsed.data.after)) return ignore("invalid_push");
    const branch = parsed.data.ref.replace(/^refs\/heads\//, "");
    if (parsed.data.repository.default_branch && branch !== parsed.data.repository.default_branch) {
      return ignore("non_default_branch");
    }
    githubRepoId = parsed.data.repository.id; prNumber = 0; headSha = parsed.data.after;
    baseSha = null; prTitle = `Push to ${branch}`.slice(0, 1000); prAction = "push";
  } else return ignore("unsupported_event");

  const repos = await Repository.find({ githubRepoId, isConnected: true, reviewEnabled: true, isDemo: false })
    .select("_id ownerId rules.autoReview").limit(MAX_REPOS_PER_DELIVERY).lean();
  if (repos.length === 0) return ignore("unknown_or_disabled_repo");
  const eligible = repos.filter((r) => r.rules.autoReview || prAction === "push");
  if (eligible.length === 0) return ignore("auto_review_disabled");

  // Batched writes instead of a save+create+update per repo (N+1).
  await Repository.updateMany({ _id: { $in: eligible.map((r) => r._id) } },
    { $set: { lastWebhookAt: new Date(), webhookStatus: "active" } });
  const results = await Promise.allSettled(eligible.map((repo) => ReviewJob.create({
    repositoryId: repo._id, ownerId: repo.ownerId, prNumber, prTitle, headSha, baseSha,
    trigger: "webhook", prAction,
    dedupeKey: sha256Hex(`${repo._id}:${prNumber}:${headSha}:webhook`),
  })));
  let enqueued = 0;
  let firstJobId: unknown = null;
  let firstRepoId: unknown = null;
  for (const [i, result] of results.entries()) {
    if (result.status === "fulfilled") {
      enqueued++;
      if (!firstJobId) { firstJobId = result.value._id; firstRepoId = eligible[i]!._id; }
    } else if (isDuplicateKey(result.reason)) {
      logger.info("Duplicate job collapsed", { githubRepoId, prNumber });
    } else {
      throw result.reason instanceof Error ? result.reason : new Error("Job enqueue failed");
    }
  }
  await WebhookDelivery.updateOne({ _id: delivery._id }, { $set: {
    status: enqueued ? "processed" : "ignored",
    ignoreReason: enqueued ? null : "duplicate_job",
    repositoryId: firstRepoId, githubRepoId, prNumber, headSha, jobId: firstJobId,
    processedAt: new Date() } });
  res.status(202).json({ data: { enqueued } });
}
