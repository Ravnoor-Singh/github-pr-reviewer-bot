
import crypto from "crypto";
import { ReviewJob, IReviewJob } from "../models/ReviewJob";
import { ReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { Repository } from "../models/Repository";
import { User } from "../models/User";
import { decryptToken } from "../utils/crypto";
import { getPr, getPrDiff, getCommitDiff, getReviewRules, postPrReview } from "../services/github";
import { parseUnifiedDiff, filterAndChunk } from "../services/diffParser";
import { reviewDiff, PROMPT_VERSION } from "../services/aiReviewer";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { isDbConnected } from "../config/db";

const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
let timer: NodeJS.Timeout | null = null;
let running = false;
let stopped = false;

async function claimJob(): Promise<IReviewJob | null> {
  const now = new Date();
  return ReviewJob.findOneAndUpdate(
    { isDemo: false, availableAt: { $lte: now },
      $or: [{ status: { $in: ["queued", "failed"] } },
            { status: "running", lockExpiresAt: { $lt: now } }] },
    { $set: { status: "running", lockedBy: workerId, lockedAt: now,
        lockExpiresAt: new Date(now.getTime() + 5 * 60 * 1000) }, $inc: { attempts: 1 } },
    { sort: { priority: -1, createdAt: 1 }, new: true }).lean();
}

async function processJob(job: IReviewJob): Promise<void> {
  const repo = await Repository.findById(job.repositoryId);
  if (!repo) throw new Error("Repository not found for job");
  const owner = await User.findById(job.ownerId).select("+githubAccessToken");
  if (!owner?.githubAccessToken) throw new Error("Owner GitHub token missing — reconnect GitHub");
  const token = decryptToken(owner.githubAccessToken);
  const isPush = job.prAction === "push";
  const pr = isPush ? null : await getPr(token, repo.ownerLogin, repo.name, job.prNumber);
  const diffText = isPush
    ? await getCommitDiff(token, repo.ownerLogin, repo.name, job.headSha)
    : await getPrDiff(token, repo.ownerLogin, repo.name, job.prNumber);

  const run = await ReviewRun.findOneAndUpdate({ jobId: job._id }, { $set: {
    repositoryId: repo._id, ownerId: job.ownerId, repoFullName: repo.fullName,
    prNumber: job.prNumber, prTitle: pr?.title ?? job.prTitle ?? `Push ${job.headSha.slice(0, 7)}`,
    prAuthorLogin: pr?.user.login ?? repo.ownerLogin,
    prUrl: pr?.html_url ?? `${repo.htmlUrl}/commit/${job.headSha}`,
    baseRef: pr?.base.ref ?? repo.defaultBranch, headRef: pr?.head.ref ?? repo.defaultBranch,
    headSha: job.headSha, trigger: job.trigger, status: "running",
    diff: diffText.slice(0, 200000), additions: pr?.additions ?? 0, deletions: pr?.deletions ?? 0,
    startedAt: new Date(), isDemo: false } }, { upsert: true, new: true });
  await ReviewJob.updateOne({ _id: job._id }, { $set: { reviewRunId: run._id } });

  const parsed = parseUnifiedDiff(diffText);
  const { files, skipped, chunks } = filterAndChunk(parsed, {
    ignorePaths: repo.rules.ignorePaths, maxFiles: repo.rules.maxFilesPerReview });
  if (files.length === 0) {
    await ReviewRun.updateOne({ _id: run._id }, { $set: { status: "skipped", skipReason: "empty_diff",
      filesSkipped: skipped.length, completedAt: new Date() } });
    return;
  }
  const rulesFromRepo = await getReviewRules(token, repo.ownerLogin, repo.name, pr?.base.ref ?? repo.defaultBranch);
  const rules = rulesFromRepo ?? repo.rules.fallbackRules ?? repo.rules.customInstructions ??
    "Follow standard best practices for bugs, security, performance and maintainability.";

  const validLines = new Map<string, Set<number>>();
  for (const f of files) {
    const set = new Set<number>();
    for (const h of f.hunks) for (const l of h.lines) if (l.newLine !== null) set.add(l.newLine);
    validLines.set(f.path, set);
  }

  let summary = "", changelog = "", riskScore = 0, cacheHits = 0, cacheMisses = 0;
  let tokensSaved = 0, promptTokens = 0, completionTokens = 0;
  const allComments: { path: string; line: number; severity: "critical" | "warning" | "suggestion";
    category: string; message: string; suggestedFix?: string }[] = [];
  for (const chunk of chunks) {
    const result = await reviewDiff(chunk, rules);
    summary = summary ? summary + "\n\n" + result.output.summary : result.output.summary;
    changelog = result.output.changelogEntry;
    riskScore = Math.max(riskScore, result.output.riskScore);
    if (result.cacheHit) cacheHits++; else cacheMisses++;
    tokensSaved += result.tokensSaved; promptTokens += result.promptTokens;
    completionTokens += result.completionTokens;
    allComments.push(...result.output.comments);
  }
  const filtered = allComments.filter((c) =>
    repo.rules.enabledSeverities.includes(c.severity) && validLines.get(c.path)?.has(c.line));
  const counts = { critical: 0, warning: 0, suggestion: 0, total: filtered.length };
  for (const c of filtered) counts[c.severity]++;

  await ReviewComment.deleteMany({ reviewRunId: run._id });
  if (filtered.length) {
    await ReviewComment.insertMany(filtered.map((c) => ({
      reviewRunId: run._id, repositoryId: repo._id, ownerId: job.ownerId,
      filePath: c.path, line: c.line, severity: c.severity, category: c.category,
      title: c.message.split("\n")[0]?.slice(0, 200) ?? "Finding", body: c.message,
      suggestion: c.suggestedFix ?? null, isDemo: false })));
  }

  let githubReviewId: number | null = null;
  if (!isPush && (repo.rules.postSummaryComment || repo.rules.postInlineComments)) {
    try {
      githubReviewId = await postPrReview(token, repo.ownerLogin, repo.name, job.prNumber, job.headSha,
        `## AI Review\n\n${summary}\n\n**Risk score:** ${riskScore}/100 · **Findings:** ${counts.total} ` +
        `(critical ${counts.critical}, warning ${counts.warning}, suggestion ${counts.suggestion})\n\n### Changelog\n${changelog}`,
        repo.rules.postInlineComments ? filtered.map((c) => ({ path: c.path, line: c.line, side: "RIGHT" as const,
          body: `**[${c.severity}] ${c.category}**\n\n${c.message}` +
            (c.suggestedFix ? `\n\n\`\`\`suggestion\n${c.suggestedFix}\n\`\`\`` : "") })) : []);
      await ReviewComment.updateMany({ reviewRunId: run._id }, { $set: { isPosted: true } });
    } catch (err) {
      logger.warn("Posting review to GitHub failed (run still completed)",
        { message: err instanceof Error ? err.message : String(err) });
    }
  }

  const completedAt = new Date();
  await ReviewRun.updateOne({ _id: run._id }, { $set: { status: "completed", summary, changelog,
    riskScore, counts, filesReviewed: files.length, filesSkipped: skipped.length,
    llmProvider: env.LLM_PROVIDER, llmModel: env.LLM_MODEL, promptVersion: PROMPT_VERSION,
    cacheHits, cacheMisses, tokensSaved,
    tokenUsage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    githubReviewId, completedAt, durationMs: completedAt.getTime() - (run.startedAt?.getTime() ?? completedAt.getTime()) } });
  await Repository.updateOne({ _id: repo._id }, { $inc: { "stats.totalRuns": 1, "stats.completedRuns": 1,
    "stats.totalComments": counts.total, "stats.criticalCount": counts.critical },
    $set: { "stats.lastRunAt": completedAt } });
}

async function tick(): Promise<void> {
  if (running || stopped || !isDbConnected()) return;
  running = true;
  try {
    let job = await claimJob();
    while (job && !stopped) {
      try {
        await processJob(job);
        await ReviewJob.updateOne({ _id: job._id }, { $set: { status: "succeeded",
          completedAt: new Date(), lockedBy: null, lockExpiresAt: null } });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const dead = job.attempts >= job.maxAttempts;
        await ReviewJob.updateOne({ _id: job._id }, { $set: {
          status: dead ? "dead" : "failed", lockedBy: null, lockExpiresAt: null,
          availableAt: new Date(Date.now() + Math.min(60000, 2000 * 2 ** job.attempts)),
          lastError: { code: "JOB_FAILED", message: message.slice(0, 500), at: new Date() },
          ...(dead ? { completedAt: new Date() } : {}) } });
        if (job.reviewRunId) await ReviewRun.updateOne({ _id: job.reviewRunId },
          { $set: { status: "failed", error: { code: "JOB_FAILED", message: message.slice(0, 500) },
            completedAt: new Date() } });
        logger.error("Review job failed", { jobId: String(job._id), dead, message });
      }
      job = stopped ? null : await claimJob();
    }
  } finally { running = false; }
}

export function startWorker(): void {
  stopped = false;
  timer = setInterval(() => { void tick(); }, 3000);
  void tick();
  logger.info("Review worker started", { workerId });
}
export function stopWorker(): void {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
}
