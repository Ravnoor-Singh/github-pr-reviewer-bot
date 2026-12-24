
import { Request, Response } from "express";
import { Repository, IRepository } from "../models/Repository";
import { User } from "../models/User";
import { decryptToken } from "../utils/crypto";
import { listUserRepos, createWebhook, deleteWebhook } from "../services/github";
import { env } from "../config/env";
import { notFound, badRequest } from "../utils/errors";
import { logger } from "../utils/logger";
import { setPrivateCache } from "../utils/http";

const MAX_REPOS = 500;

// Client contract: stats/rules are always objects (never null), even for a
// brand-new user whose GitHub repos are not connected yet. Returning null
// here crashed Overview/Repos on `repo.stats.totalReviews`.
export const ZERO_REPO_STATS = { totalReviews: 0, criticalCount: 0, warningCount: 0,
  suggestionCount: 0, lastReviewAt: null as string | null };
export const DEFAULT_REPO_RULES = { autoReview: true, postSummaryComment: true,
  postInlineComments: true, enabledSeverities: ["critical", "warning", "suggestion"],
  ignorePaths: [] as string[], maxFilesPerReview: 50, customInstructions: "",
  fallbackRules: [] as string[] };

function serializeStats(stats: IRepository["stats"] | null | undefined) {
  if (!stats) return { ...ZERO_REPO_STATS };
  return { totalReviews: stats.completedRuns ?? stats.totalRuns ?? 0,
    criticalCount: stats.criticalCount ?? 0, warningCount: 0, suggestionCount: 0,
    lastReviewAt: stats.lastRunAt ? new Date(stats.lastRunAt).toISOString() : null };
}
function serializeRules(rules: IRepository["rules"] | null | undefined) {
  if (!rules) return { ...DEFAULT_REPO_RULES };
  return { ...DEFAULT_REPO_RULES, ...rules,
    customInstructions: rules.customInstructions ?? "",
    fallbackRules: Array.isArray(rules.fallbackRules) ? rules.fallbackRules
      : rules.fallbackRules ? [rules.fallbackRules] : [] };
}

function serialize(r: IRepository & { _id: unknown }) {
  // Whitelist: webhookId and ownerId are internal and never leave the server.
  return { id: String(r._id), githubRepoId: r.githubRepoId, ownerLogin: r.ownerLogin, name: r.name,
    fullName: r.fullName, isPrivate: r.isPrivate, defaultBranch: r.defaultBranch, htmlUrl: r.htmlUrl,
    isConnected: r.isConnected, reviewEnabled: r.reviewEnabled, webhookStatus: r.webhookStatus,
    lastWebhookAt: r.lastWebhookAt, rules: serializeRules(r.rules), stats: serializeStats(r.stats), isDemo: r.isDemo };
}
async function ownerToken(userId: string): Promise<string> {
  const user = await User.findById(userId).select("+githubAccessToken").lean();
  if (!user?.githubAccessToken) throw badRequest("GitHub token missing — sign in again");
  return decryptToken(user.githubAccessToken);
}

export async function listRepos(req: Request, res: Response): Promise<void> {
  if (req.user!.isDemo) {
    const repos = await Repository.find({ isDemo: true }).sort({ updatedAt: -1 }).limit(MAX_REPOS).lean();
    setPrivateCache(res, 60);
    res.json({ data: repos.map(serialize), total: repos.length }); return;
  }
  // Ownership scope: only repos whose ownerId is the caller.
  const [connected, ghRepos] = await Promise.all([
    Repository.find({ ownerId: req.user!.id, isDemo: false })
      .sort({ updatedAt: -1 }).limit(MAX_REPOS).lean(),
    listUserRepos(await ownerToken(req.user!.id)).catch((err: Error) => {
      logger.warn("GitHub repo list failed", { message: err.message }); return [];
    }),
  ]);
  const byGhId = new Map(connected.map((r) => [r.githubRepoId, r]));
  const ghIds = new Set(ghRepos.map((g) => g.id));
  const merged = ghRepos.map((g) => {
    const existing = byGhId.get(g.id);
    if (existing) return serialize(existing);
    return { id: `gh-${g.id}`, githubRepoId: g.id, ownerLogin: g.owner.login, name: g.name,
      fullName: g.full_name, isPrivate: g.private, defaultBranch: g.default_branch, htmlUrl: g.html_url,
      isConnected: false, reviewEnabled: true, webhookStatus: "unknown" as const, lastWebhookAt: null,
      rules: { ...DEFAULT_REPO_RULES }, stats: { ...ZERO_REPO_STATS }, isDemo: false };
  });
  for (const r of connected) if (!ghIds.has(r.githubRepoId)) merged.push(serialize(r));
  res.json({ data: merged.slice(0, MAX_REPOS), total: Math.min(merged.length, MAX_REPOS) });
}

export async function connectRepo(req: Request, res: Response): Promise<void> {
  const token = await ownerToken(req.user!.id);
  // Resolve against the caller's own GitHub repos only — a repo the caller
  // cannot access on GitHub can never be connected under their account.
  const ghRepos = await listUserRepos(token);
  const param = req.params["repoId"]!;
  const gh = ghRepos.find((g) => String(g.id) === param.replace(/^gh-/, "") || g.full_name === param);
  if (!gh) throw notFound("Repository not found on GitHub account");
  let webhookId: number | null = null;
  let webhookStatus: IRepository["webhookStatus"] = "unknown";
  if (env.GITHUB_WEBHOOK_SECRET) {
    try {
      webhookId = await createWebhook(token, gh.owner.login, gh.name,
        `${env.PUBLIC_API_URL}/api/webhooks/github`, env.GITHUB_WEBHOOK_SECRET);
      webhookStatus = "active";
    } catch (err) {
      webhookStatus = "error";
      logger.warn("Webhook creation failed", { message: err instanceof Error ? err.message : "" });
    }
  }
  const repo = await Repository.findOneAndUpdate(
    { ownerId: req.user!.id, githubRepoId: gh.id },
    { $set: { ownerLogin: gh.owner.login, name: gh.name, fullName: gh.full_name, isPrivate: gh.private,
      defaultBranch: gh.default_branch, htmlUrl: gh.html_url, isConnected: true, disconnectedAt: null,
      lastSyncedAt: new Date(), webhookStatus, isDemo: false, ...(webhookId ? { webhookId } : {}) } },
    { upsert: true, new: true }).lean();
  res.status(201).json({ data: serialize(repo) });
}

export async function patchRepo(req: Request, res: Response): Promise<void> {
  const body = req.body as { reviewEnabled?: boolean; rules?: Record<string, unknown> };
  const update: Record<string, unknown> = {};
  if (body.reviewEnabled !== undefined) update["reviewEnabled"] = body.reviewEnabled;
  // Body is Zod-validated with .strict(), so rule keys are a fixed allowlist.
  if (body.rules) for (const [k, v] of Object.entries(body.rules)) update[`rules.${k}`] = v;
  const repo = await Repository.findOneAndUpdate(
    { _id: req.params["repoId"], ownerId: req.user!.id, isDemo: false },
    { $set: update }, { new: true, runValidators: true }).lean();
  if (!repo) throw notFound("Repository not found");
  res.json({ data: serialize(repo) });
}

export async function disconnectRepo(req: Request, res: Response): Promise<void> {
  const repo = await Repository.findOne({ _id: req.params["repoId"], ownerId: req.user!.id, isDemo: false });
  if (!repo) throw notFound("Repository not found");
  if (repo.webhookId) {
    try { await deleteWebhook(await ownerToken(req.user!.id), repo.ownerLogin, repo.name, repo.webhookId); }
    catch (err) { logger.warn("Webhook delete failed", { message: err instanceof Error ? err.message : "" }); }
  }
  repo.isConnected = false; repo.webhookId = null; repo.webhookStatus = "missing";
  repo.disconnectedAt = new Date();
  await repo.save();
  res.json({ data: serialize(repo.toObject()) });
}
