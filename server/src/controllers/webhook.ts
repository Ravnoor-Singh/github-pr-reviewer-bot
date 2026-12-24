
import { Request, Response } from "express";
import { env } from "../config/env";
import { verifyWebhookSignature, sha256Hex } from "../utils/crypto";
import { WebhookDelivery } from "../models/WebhookDelivery";
import { Repository } from "../models/Repository";
import { ReviewJob } from "../models/ReviewJob";
import { webhookPrPayload, webhookPushPayload } from "../validators/schemas";
import { logger } from "../utils/logger";

export async function githubWebhook(req: Request, res: Response): Promise<void> {
  const raw = req.body as Buffer;
  if (!env.GITHUB_WEBHOOK_SECRET) {
    res.status(503).json({ error: "Webhook secret not configured", code: "NOT_CONFIGURED" }); return;
  }
  const signature = req.header("x-hub-signature-256");
  if (!verifyWebhookSignature(raw, signature, env.GITHUB_WEBHOOK_SECRET)) {
    res.status(401).json({ error: "Invalid signature", code: "INVALID_SIGNATURE" }); return;
  }
  const deliveryId = req.header("x-github-delivery") ?? sha256Hex(raw);
  const event = req.header("x-github-event") ?? "unknown";
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(raw.toString("utf8")) as Record<string, unknown>; }
  catch { res.status(400).json({ error: "Invalid JSON", code: "BAD_REQUEST" }); return; }

  const existing = await WebhookDelivery.findOne({ deliveryId }).lean();
  if (existing) { res.status(202).json({ data: { duplicate: true } }); return; }
  const delivery = await WebhookDelivery.create({ deliveryId, event,
    action: typeof payload["action"] === "string" ? payload["action"] : null,
    payloadHash: sha256Hex(raw), signatureValid: true, status: "received" });

  const ignore = async (reason: string) => {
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
    const branch = parsed.data.ref.replace("refs/heads/", "");
    if (parsed.data.repository.default_branch && branch !== parsed.data.repository.default_branch) {
      return ignore("non_default_branch");
    }
    githubRepoId = parsed.data.repository.id; prNumber = 0; headSha = parsed.data.after;
    baseSha = null; prTitle = `Push to ${branch}`; prAction = "push";
  } else return ignore("unsupported_event");

  const repos = await Repository.find({ githubRepoId, isConnected: true, reviewEnabled: true, isDemo: false });
  if (repos.length === 0) return ignore("unknown_or_disabled_repo");
  let enqueued = 0;
  for (const repo of repos) {
    if (!repo.rules.autoReview && prAction !== "push") continue;
    repo.lastWebhookAt = new Date(); repo.webhookStatus = "active";
    await repo.save();
    const dedupeKey = sha256Hex(`${repo._id}:${prNumber}:${headSha}:webhook`);
    try {
      const job = await ReviewJob.create({ repositoryId: repo._id, ownerId: repo.ownerId,
        prNumber, prTitle, headSha, baseSha, trigger: "webhook", prAction, dedupeKey });
      await WebhookDelivery.updateOne({ _id: delivery._id },
        { $set: { repositoryId: repo._id, githubRepoId, prNumber, headSha, jobId: job._id } });
      enqueued++;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) logger.info("Duplicate job collapsed", { dedupeKey });
      else throw err;
    }
  }
  await WebhookDelivery.updateOne({ _id: delivery._id },
    { $set: { status: enqueued ? "processed" : "ignored",
      ignoreReason: enqueued ? null : "auto_review_disabled", processedAt: new Date() } });
  res.status(202).json({ data: { enqueued } });
}
