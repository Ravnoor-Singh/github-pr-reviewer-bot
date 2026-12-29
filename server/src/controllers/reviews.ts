
import { Request, Response } from "express";
import { Types } from "mongoose";
import { ReviewRun, IReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { ReviewJob } from "../models/ReviewJob";
import { Repository } from "../models/Repository";
import { sha256Hex } from "../utils/crypto";
import { notFound, conflict } from "../utils/errors";
import { setPrivateCache } from "../utils/http";
import { isStaleActiveJob } from "../workers/jobRecovery";

function serialize(r: IReviewRun) {
  return { id: String(r._id), repositoryId: String(r.repositoryId), repoFullName: r.repoFullName,
    prNumber: r.prNumber, prTitle: r.prTitle, prAuthorLogin: r.prAuthorLogin, prUrl: r.prUrl,
    baseRef: r.baseRef, headRef: r.headRef, headSha: r.headSha, status: r.status,
    summary: r.summary, changelog: r.changelog, riskScore: r.riskScore, counts: r.counts,
    filesReviewed: r.filesReviewed, filesSkipped: r.filesSkipped, additions: r.additions,
    deletions: r.deletions, cacheHits: r.cacheHits, cacheMisses: r.cacheMisses,
    tokensSaved: r.tokensSaved, durationMs: r.durationMs, diff: r.diff ?? null,
    createdAt: r.createdAt, isDemo: r.isDemo };
}
// Ownership scope: demo sees only demo data; a user sees only their own runs.
const scope = (req: Request) => req.user!.isDemo ? { isDemo: true } : { ownerId: req.user!.id, isDemo: false };

export async function listReviews(req: Request, res: Response): Promise<void> {
  const q = req.query as unknown as { status?: string; severity?: string; repositoryId?: string; page: number; limit: number };
  const filter: Record<string, unknown> = { ...scope(req) };
  if (q.status) filter["status"] = q.status;
  if (q.severity) filter[`counts.${q.severity}`] = { $gt: 0 };
  if (q.repositoryId) filter["repositoryId"] = q.repositoryId;
  const [runs, total] = await Promise.all([
    // Exclude the (up to 200k) diff from list payloads; detail view includes it.
    ReviewRun.find(filter).select("-diff").sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    ReviewRun.countDocuments(filter),
  ]);
  setPrivateCache(res, req.user!.isDemo ? 60 : 15);
  res.json({ data: runs.map(serialize), total, page: q.page, limit: q.limit });
}

export async function getReview(req: Request, res: Response): Promise<void> {
  const run = await ReviewRun.findOne({ _id: req.params["reviewId"], ...scope(req) }).lean();
  if (!run) throw notFound("Review not found");
  const comments = await ReviewComment.find({ reviewRunId: run._id })
    .sort({ filePath: 1, line: 1 }).limit(500).lean();
  setPrivateCache(res, req.user!.isDemo ? 60 : 15);
  res.json({ data: { ...serialize(run), comments: comments.map((c) => ({
    id: String(c._id), filePath: c.filePath, line: c.line, severity: c.severity,
    category: c.category, title: c.title, body: c.body, suggestion: c.suggestion,
    fixStatus: c.fixStatus ?? "none", fixCommitSha: c.fixCommitSha ?? null,
    fixedAt: c.fixedAt ?? null })) } });
}

export async function rerunReview(req: Request, res: Response): Promise<void> {
  const run = await ReviewRun.findOne({ _id: req.params["reviewId"], ownerId: req.user!.id, isDemo: false })
    .select("repositoryId prNumber prTitle headSha").lean();
  if (!run) throw notFound("Review not found");
  const repo = await Repository.findOne({ _id: run.repositoryId, ownerId: req.user!.id, isDemo: false })
    .select("isConnected").lean();
  if (!repo?.isConnected) throw conflict("Repository is disconnected");
  // Collapse duplicate reruns: one queued/running job per repo+PR+SHA at a
  // time — but a job stuck queued/running with no heartbeat for >5min is
  // orphaned (dead worker / instance replaced), so revive it in place
  // instead of blocking every future rerun with "already queued".
  const dedupeKey = sha256Hex(`${run.repositoryId}:${run.prNumber}:${run.headSha}:manual`);
  const active = await ReviewJob.findOne({ repositoryId: run.repositoryId, prNumber: run.prNumber,
    headSha: run.headSha, status: { $in: ["queued", "running", "failed"] } })
    .select("_id status createdAt updatedAt availableAt lockedAt lockExpiresAt heartbeatAt").lean();
  if (active && active.status !== "failed" && !isStaleActiveJob(active)) {
    throw conflict("A review for this commit is already queued or running");
  }
  if (active) {
    // Revive atomically (same doc, so the partial unique dedupe index is
    // respected); a failed job pending retry-backoff is expedited too.
    const revived = await ReviewJob.findOneAndUpdate(
      { _id: active._id, status: active.status, updatedAt: active.updatedAt },
      { $set: { status: "queued", trigger: "manual", prAction: "manual", priority: 10,
          attempts: 0, availableAt: new Date(), lockedBy: null, lockedAt: null,
          lockExpiresAt: null, heartbeatAt: null } },
      { new: true }).select("_id status").lean();
    if (!revived) throw conflict("A review for this commit is already queued or running");
    res.status(202).json({ data: { jobId: String(revived._id), status: revived.status, revived: true } });
    return;
  }
  try {
    const job = await ReviewJob.create({ repositoryId: run.repositoryId, ownerId: req.user!.id,
      prNumber: run.prNumber, prTitle: run.prTitle, headSha: run.headSha, trigger: "manual",
      prAction: "manual", priority: 10, dedupeKey });
    res.status(202).json({ data: { jobId: String(job._id), status: job.status } });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw conflict("A review for this commit is already queued or running");
    }
    throw err;
  }
}

interface AnalyticsTotals {
  totalReviews: number; critical: number; warning: number; suggestion: number;
  hits: number; misses: number; tokensSaved: number; durationSum: number;
}
interface AnalyticsDay { _id: string; critical: number; warning: number; suggestion: number; }

export async function analyticsOverview(req: Request, res: Response): Promise<void> {
  // Aggregation $match does NOT cast like find(): ownerId is an ObjectId in
  // Mongo, so a string ownerId matches nothing (overview showed all zeros
  // for real users while demo, scoped by boolean, worked). Cast explicitly.
  const match = req.user!.isDemo
    ? { isDemo: true, status: "completed" }
    : { ownerId: new Types.ObjectId(req.user!.id), isDemo: false, status: "completed" };
  // Aggregate in Mongo instead of loading every run (with diffs) into memory.
  const [totalsAgg, trendAgg] = await Promise.all([
    ReviewRun.aggregate<AnalyticsTotals>([
      { $match: match },
      { $group: { _id: null,
        totalReviews: { $sum: 1 },
        critical: { $sum: "$counts.critical" }, warning: { $sum: "$counts.warning" },
        suggestion: { $sum: "$counts.suggestion" },
        hits: { $sum: "$cacheHits" }, misses: { $sum: "$cacheMisses" },
        tokensSaved: { $sum: "$tokensSaved" },
        durationSum: { $sum: { $ifNull: ["$durationMs", 0] } } } },
    ]),
    ReviewRun.aggregate<AnalyticsDay>([
      { $match: match },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
        critical: { $sum: "$counts.critical" }, warning: { $sum: "$counts.warning" },
        suggestion: { $sum: "$counts.suggestion" } } },
      { $sort: { _id: -1 } }, { $limit: 366 },
    ]),
  ]);
  const t = totalsAgg[0] ?? { totalReviews: 0, critical: 0, warning: 0, suggestion: 0,
    hits: 0, misses: 0, tokensSaved: 0, durationSum: 0 };
  setPrivateCache(res, req.user!.isDemo ? 60 : 30);
  // Always a zeroed object for a user with no reviews yet — never null,
  // and every field numeric even if an aggregation sum comes back null.
  res.json({ data: {
    totalReviews: t.totalReviews ?? 0, criticalCount: t.critical ?? 0,
    warningCount: t.warning ?? 0, suggestionCount: t.suggestion ?? 0,
    cacheHitRate: (t.hits ?? 0) + (t.misses ?? 0) === 0 ? 0
      : (t.hits ?? 0) / ((t.hits ?? 0) + (t.misses ?? 0)),
    tokensSaved: t.tokensSaved ?? 0,
    avgLatencyMs: !t.totalReviews ? 0 : Math.round((t.durationSum ?? 0) / t.totalReviews),
    trend: trendAgg.reverse().map((d) => ({ date: d._id, critical: d.critical ?? 0,
      warning: d.warning ?? 0, suggestion: d.suggestion ?? 0 })),
  } });
}
