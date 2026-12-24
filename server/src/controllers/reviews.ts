
import { Request, Response } from "express";
import { ReviewRun, IReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { ReviewJob } from "../models/ReviewJob";
import { Repository } from "../models/Repository";
import { sha256Hex } from "../utils/crypto";
import { notFound, conflict } from "../utils/errors";

function serialize(r: IReviewRun) {
  return { id: String(r._id), repositoryId: String(r.repositoryId), repoFullName: r.repoFullName,
    prNumber: r.prNumber, prTitle: r.prTitle, prAuthorLogin: r.prAuthorLogin, prUrl: r.prUrl,
    baseRef: r.baseRef, headRef: r.headRef, headSha: r.headSha, status: r.status,
    summary: r.summary, changelog: r.changelog, riskScore: r.riskScore, counts: r.counts,
    filesReviewed: r.filesReviewed, filesSkipped: r.filesSkipped, additions: r.additions,
    deletions: r.deletions, cacheHits: r.cacheHits, cacheMisses: r.cacheMisses,
    tokensSaved: r.tokensSaved, durationMs: r.durationMs, diff: r.diff,
    createdAt: r.createdAt, isDemo: r.isDemo };
}
const scope = (req: Request) => req.user!.isDemo ? { isDemo: true } : { ownerId: req.user!.id, isDemo: false };

export async function listReviews(req: Request, res: Response): Promise<void> {
  const q = req.query as unknown as { status?: string; repositoryId?: string; page: number; limit: number };
  const filter: Record<string, unknown> = { ...scope(req) };
  if (q.status) filter["status"] = q.status;
  if (q.repositoryId) filter["repositoryId"] = q.repositoryId;
  const [runs, total] = await Promise.all([
    ReviewRun.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    ReviewRun.countDocuments(filter),
  ]);
  res.json({ data: runs.map(serialize), total, page: q.page, limit: q.limit });
}

export async function getReview(req: Request, res: Response): Promise<void> {
  const run = await ReviewRun.findOne({ _id: req.params["reviewId"], ...scope(req) }).lean();
  if (!run) throw notFound("Review not found");
  const comments = await ReviewComment.find({ reviewRunId: run._id })
    .sort({ filePath: 1, line: 1 }).lean();
  res.json({ data: { ...serialize(run), comments: comments.map((c) => ({
    id: String(c._id), filePath: c.filePath, line: c.line, severity: c.severity,
    category: c.category, title: c.title, body: c.body, suggestion: c.suggestion })) } });
}

export async function rerunReview(req: Request, res: Response): Promise<void> {
  const run = await ReviewRun.findOne({ _id: req.params["reviewId"], ownerId: req.user!.id, isDemo: false }).lean();
  if (!run) throw notFound("Review not found");
  const repo = await Repository.findById(run.repositoryId).lean();
  if (!repo?.isConnected) throw conflict("Repository is disconnected");
  const dedupeKey = sha256Hex(`${run.repositoryId}:${run.prNumber}:${run.headSha}:manual:${Date.now()}`);
  const job = await ReviewJob.create({ repositoryId: run.repositoryId, ownerId: req.user!.id,
    prNumber: run.prNumber, prTitle: run.prTitle, headSha: run.headSha, trigger: "manual",
    prAction: "manual", priority: 10, dedupeKey });
  res.status(202).json({ data: { jobId: String(job._id), status: job.status } });
}

export async function analyticsOverview(req: Request, res: Response): Promise<void> {
  const runs = await ReviewRun.find({ ...scope(req), status: "completed" })
    .sort({ createdAt: 1 }).lean();
  const total = runs.length;
  const sum = (fn: (r: IReviewRun) => number) => runs.reduce((a, r) => a + fn(r), 0);
  const hits = sum((r) => r.cacheHits), misses = sum((r) => r.cacheMisses);
  const byDay = new Map<string, { date: string; critical: number; warning: number; suggestion: number }>();
  for (const r of runs) {
    const date = r.createdAt.toISOString().slice(0, 10);
    const entry = byDay.get(date) ?? { date, critical: 0, warning: 0, suggestion: 0 };
    entry.critical += r.counts.critical; entry.warning += r.counts.warning;
    entry.suggestion += r.counts.suggestion;
    byDay.set(date, entry);
  }
  res.json({ data: {
    totalReviews: total, criticalCount: sum((r) => r.counts.critical),
    warningCount: sum((r) => r.counts.warning), suggestionCount: sum((r) => r.counts.suggestion),
    cacheHitRate: hits + misses === 0 ? 0 : hits / (hits + misses),
    tokensSaved: sum((r) => r.tokensSaved),
    avgLatencyMs: total === 0 ? 0 : Math.round(sum((r) => r.durationMs ?? 0) / total),
    trend: [...byDay.values()],
  } });
}
