
import crypto from "crypto";
import { ReviewJob, IReviewJob } from "../models/ReviewJob";
import { ReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { Repository } from "../models/Repository";
import { User } from "../models/User";
import { decryptToken } from "../utils/crypto";
import { getPr, getPrDiff, getCommitDiff, getReviewRules, postPrReview } from "../services/github";
import { parseUnifiedDiff, filterAndChunk } from "../services/diffParser";
import { reviewDiff, PROMPT_VERSION, serverLlmConfig, type LlmConfig } from "../services/aiReviewer";
import { env } from "../config/env";
import { logger, redactString } from "../utils/logger";
import { isDbConnected } from "../config/db";
import { STALE_JOB_MS, staleQueuedFilter, staleRunningFilter } from "./jobRecovery";

const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
// Lock is short and heartbeat-extended: a dead worker's job becomes
// reclaimable within minutes instead of sitting "running" for ages.
const LOCK_MS = STALE_JOB_MS;
const HEARTBEAT_MS = 30 * 1000;
const RECOVERY_INTERVAL_MS = 60 * 1000;
// If a tick somehow wedges (hung socket, stalled claim), later ticks must
// not be suppressed forever — atomic claiming makes a concurrent tick safe.
const TICK_WATCHDOG_MS = 10 * 60 * 1000;
const MAX_INLINE_COMMENTS = 50;
let timer: NodeJS.Timeout | null = null;
let activeTicks = 0;
let tickStartedAt = 0;
let lastRecoveryAt = 0;
let stopped = false;

/**
 * Claim one job: queued, failed-and-due (retry backoff), or running with an
 * expired lock (stale-lock reclaim after a crashed worker). Atomic via
 * findOneAndUpdate, so two workers can never claim the same job.
 */
async function claimJob(): Promise<IReviewJob | null> {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - STALE_JOB_MS);
  return ReviewJob.findOneAndUpdate(
    { isDemo: false, availableAt: { $lte: now },
      $or: [{ status: { $in: ["queued", "failed"] } },
            // Orphaned running job: lock expired OR heartbeat went silent
            // (worker died / instance replaced before lock expiry).
            { status: "running", $or: [{ lockExpiresAt: { $lt: now } },
              { heartbeatAt: { $lt: staleCutoff } },
              { heartbeatAt: null, lockedAt: { $lt: staleCutoff } }] }] },
    { $set: { status: "running", lockedBy: workerId, lockedAt: now, heartbeatAt: now,
        lockExpiresAt: new Date(now.getTime() + LOCK_MS) }, $inc: { attempts: 1 } },
    { sort: { priority: -1, createdAt: 1 }, new: true }).lean();
}

/** Extend our lock while processing so a long LLM run isn't reclaimed. */
function startHeartbeat(jobId: IReviewJob["_id"]): NodeJS.Timeout {
  const beat = setInterval(() => {
    const now = new Date();
    void ReviewJob.updateOne({ _id: jobId, lockedBy: workerId, status: "running" },
      { $set: { heartbeatAt: now, lockExpiresAt: new Date(now.getTime() + LOCK_MS) } })
      .catch(() => undefined);
  }, HEARTBEAT_MS);
  beat.unref();
  return beat;
}

async function processJob(job: IReviewJob): Promise<void> {
  // Idempotency: if a previous attempt completed the run but died before
  // marking the job succeeded, don't re-review, re-post, or double-count stats.
  const existingRun = await ReviewRun.findOne({ jobId: job._id }).select("status").lean();
  if (existingRun && (existingRun.status === "completed" || existingRun.status === "skipped")) return;

  const repo = await Repository.findById(job.repositoryId).lean();
  if (!repo) throw new Error("Repository not found for job");
  if (String(repo.ownerId) !== String(job.ownerId)) throw new Error("Job owner does not own repository");
  const owner = await User.findById(job.ownerId).select("+githubAccessToken +llmApiKey llmProvider llmModel").lean();
  if (!owner?.githubAccessToken) throw new Error("Owner GitHub token missing — reconnect GitHub");
  const token = decryptToken(owner.githubAccessToken);
  // BYOK first: the repo owner's own key/model when saved; server env key
  // is only the fallback. The key itself is never logged.
  let llmConfig: LlmConfig = serverLlmConfig();
  if (owner.llmApiKey && owner.llmProvider && owner.llmModel) {
    try {
      llmConfig = { provider: owner.llmProvider, model: owner.llmModel,
        apiKey: decryptToken(owner.llmApiKey),
        fallbackModel: owner.llmProvider === "gemini" ? env.LLM_FALLBACK_MODEL : null };
    } catch {
      logger.warn("BYOK key could not be decrypted; using server LLM key", { ownerId: String(job.ownerId) });
    }
  }
  const isPush = job.prAction === "push";
  const pr = isPush ? null : await getPr(token, repo.ownerLogin, repo.name, job.prNumber);
  const diffText = isPush
    ? await getCommitDiff(token, repo.ownerLogin, repo.name, job.headSha)
    : await getPrDiff(token, repo.ownerLogin, repo.name, job.prNumber);

  const parsed = parseUnifiedDiff(diffText);
  const startedAt = new Date();
  // Reset per-attempt fields so a retry never shows stale summary/counts,
  // and clear stale comments up front (not just on success).
  const run = await ReviewRun.findOneAndUpdate({ jobId: job._id }, { $set: {
    repositoryId: repo._id, ownerId: job.ownerId, repoFullName: repo.fullName,
    prNumber: job.prNumber, prTitle: (pr?.title ?? job.prTitle ?? `Push ${job.headSha.slice(0, 7)}`).slice(0, 1000),
    prAuthorLogin: pr?.user.login ?? repo.ownerLogin,
    prUrl: pr?.html_url ?? `${repo.htmlUrl}/commit/${job.headSha}`,
    baseRef: pr?.base.ref ?? repo.defaultBranch, headRef: pr?.head.ref ?? repo.defaultBranch,
    headSha: job.headSha, trigger: job.trigger, status: "running", skipReason: null,
    summary: null, changelog: null, riskScore: null, error: null, githubReviewId: null,
    counts: { critical: 0, warning: 0, suggestion: 0, total: 0 },
    cacheHits: 0, cacheMisses: 0, tokensSaved: 0, tokenUsage: null, completedAt: null, durationMs: null,
    diff: diffText.slice(0, 200000),
    additions: pr?.additions ?? parsed.reduce((a, f) => a + f.additions, 0),
    deletions: pr?.deletions ?? parsed.reduce((a, f) => a + f.deletions, 0),
    startedAt, isDemo: false } }, { upsert: true, new: true }).lean();
  await Promise.all([
    ReviewJob.updateOne({ _id: job._id, lockedBy: workerId }, { $set: { reviewRunId: run._id } }),
    ReviewComment.deleteMany({ reviewRunId: run._id }),
  ]);

  const { files, skipped, chunks } = filterAndChunk(parsed, {
    ignorePaths: repo.rules.ignorePaths, maxFiles: repo.rules.maxFilesPerReview });
  if (files.length === 0) {
    await ReviewRun.updateOne({ _id: run._id }, { $set: { status: "skipped", skipReason: "empty_diff",
      filesReviewed: 0, filesSkipped: skipped.length, completedAt: new Date(),
      durationMs: Date.now() - startedAt.getTime() } });
    return;
  }
  const rulesFromRepo = await getReviewRules(token, repo.ownerLogin, repo.name, pr?.base.ref ?? repo.defaultBranch);
  const rules = rulesFromRepo ?? repo.rules.fallbackRules ?? repo.rules.customInstructions ??
    "Follow standard best practices for bugs, security, performance and maintainability.";

  // Only lines actually present in the diff (new side) may be commented on;
  // hallucinated paths/lines from the model are dropped here.
  const validLines = new Map<string, Set<number>>();
  for (const f of files) {
    const set = new Set<number>();
    for (const h of f.hunks) for (const l of h.lines) if (l.newLine !== null) set.add(l.newLine);
    validLines.set(f.path, set);
  }

  let summary = "", changelog = "", riskScore = 0, cacheHits = 0, cacheMisses = 0;
  let usedProvider: string = llmConfig.provider, usedModel: string = llmConfig.model;
  let tokensSaved = 0, promptTokens = 0, completionTokens = 0;
  const allComments: { path: string; line: number; severity: "critical" | "warning" | "suggestion";
    category: string; message: string; suggestedFix?: string | null }[] = [];
  for (const chunk of chunks) {
    const result = await reviewDiff(chunk, rules, llmConfig);
    summary = summary ? summary + "\n\n" + result.output.summary : result.output.summary;
    changelog = result.output.changelogEntry;
    riskScore = Math.max(riskScore, result.output.riskScore);
    if (result.cacheHit) cacheHits++; else cacheMisses++;
    usedProvider = result.llmProvider; usedModel = result.llmModel;
    tokensSaved += result.tokensSaved; promptTokens += result.promptTokens;
    completionTokens += result.completionTokens;
    allComments.push(...result.output.comments);
  }
  const severityRank = { critical: 0, warning: 1, suggestion: 2 } as const;
  const seen = new Set<string>();
  const filtered = allComments
    .filter((c) => repo.rules.enabledSeverities.includes(c.severity) && validLines.get(c.path)?.has(c.line))
    .filter((c) => {
      const key = `${c.path}:${c.line}:${c.severity}:${c.message}`;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    })
    .sort((a, b) => severityRank[a.severity] - severityRank[b.severity])
    .slice(0, MAX_INLINE_COMMENTS);
  const counts = { critical: 0, warning: 0, suggestion: 0, total: filtered.length };
  for (const c of filtered) counts[c.severity]++;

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
            // Strip code fences from the fix so it can't break out of the suggestion block.
            (c.suggestedFix ? `\n\n\`\`\`suggestion\n${c.suggestedFix.replace(/```/g, "`")}\n\`\`\`` : "") })) : []);
      await ReviewComment.updateMany({ reviewRunId: run._id }, { $set: { isPosted: true } });
    } catch (err) {
      logger.warn("Posting review to GitHub failed (run still completed)",
        { message: err instanceof Error ? err.message : String(err) });
    }
  }

  const completedAt = new Date();
  await ReviewRun.updateOne({ _id: run._id }, { $set: { status: "completed", summary, changelog,
    riskScore, counts, filesReviewed: files.length, filesSkipped: skipped.length,
    llmProvider: usedProvider, llmModel: usedModel, promptVersion: PROMPT_VERSION,
    cacheHits, cacheMisses, tokensSaved,
    tokenUsage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    githubReviewId, completedAt, durationMs: completedAt.getTime() - startedAt.getTime() } });
  await Repository.updateOne({ _id: repo._id }, { $inc: { "stats.totalRuns": 1, "stats.completedRuns": 1,
    "stats.totalComments": counts.total, "stats.criticalCount": counts.critical },
    $set: { "stats.lastRunAt": completedAt } });
}

async function failJob(job: IReviewJob, message: string, forceDead: boolean): Promise<void> {
  const dead = forceDead || job.attempts >= job.maxAttempts;
  const safeMessage = redactString(message).slice(0, 500);
  // Conditional on still holding the lock: if it was reclaimed, the new
  // owner drives the state machine, not us.
  await ReviewJob.updateOne({ _id: job._id, lockedBy: workerId }, { $set: {
    status: dead ? "dead" : "failed", lockedBy: null, lockedAt: null, lockExpiresAt: null, heartbeatAt: null,
    availableAt: new Date(Date.now() + Math.min(60000, 2000 * 2 ** job.attempts)),
    lastError: { code: "JOB_FAILED", message: safeMessage, at: new Date() },
    ...(dead ? { completedAt: new Date() } : {}) } });
  const runId = job.reviewRunId ??
    (await ReviewRun.findOne({ jobId: job._id }).select("_id").lean())?._id;
  if (runId) {
    await ReviewRun.updateOne({ _id: runId, status: { $nin: ["completed", "skipped"] } },
      { $set: { status: "failed", error: { code: "JOB_FAILED", message: safeMessage },
        completedAt: new Date() } });
  }
  logger.error("Review job failed", { jobId: String(job._id), dead, message: safeMessage });
}

// Jobs spend most of their life waiting on GitHub/LLM HTTP, so a few
// parallel lanes multiply throughput without meaningful CPU/DB load.
// Atomic claiming keeps lanes (and processes) from double-processing.
const WORKER_CONCURRENCY = 3;

async function lane(): Promise<void> {
    let job: IReviewJob | null;
    try { job = await claimJob(); } catch (err) {
      logger.warn("Job claim failed; next tick will retry",
        { message: err instanceof Error ? err.message : String(err) });
      return;
    }
    while (job && !stopped) {
      // Attempts exhausted via repeated crashes (no catch ever ran): dead-letter
      // instead of reclaiming forever.
      if (job.attempts > job.maxAttempts) {
        await failJob(job, "Max attempts exceeded", true);
      } else {
        const heartbeat = startHeartbeat(job._id);
        try {
          await processJob(job);
          const done = await ReviewJob.updateOne({ _id: job._id, lockedBy: workerId },
            { $set: { status: "succeeded", completedAt: new Date(),
              lockedBy: null, lockedAt: null, lockExpiresAt: null, heartbeatAt: null } });
          if (done.matchedCount === 0) {
            logger.warn("Job lock lost before completion; leaving state to new owner",
              { jobId: String(job._id) });
          }
        } catch (err) {
          await failJob(job, err instanceof Error ? err.message : String(err), false);
        } finally {
          clearInterval(heartbeat);
        }
      }
      if (stopped) break;
      try { job = await claimJob(); } catch { break; }
    }
}

/**
 * Recover orphaned jobs: running jobs whose worker died (stale heartbeat /
 * expired lock) go back to queued; queued jobs nobody claimed in time are
 * made due immediately at manual-rerun priority. Runs on startup (Render
 * cold start / deploy replaces the instance that owned the lock) and then
 * periodically, so a wedged queue self-heals without a restart.
 */
export async function recoverOrphanedJobs(now: Date = new Date()): Promise<{ requeued: number; revived: number }> {
  const [running, queued] = await Promise.all([
    ReviewJob.updateMany({ isDemo: false, ...staleRunningFilter(now) },
      { $set: { status: "queued", lockedBy: null, lockedAt: null, lockExpiresAt: null,
          heartbeatAt: null, availableAt: now } }),
    ReviewJob.updateMany({ isDemo: false, ...staleQueuedFilter(now) },
      { $set: { availableAt: now, priority: 10 } }),
  ]);
  const result = { requeued: running.modifiedCount, revived: queued.modifiedCount };
  if (result.requeued || result.revived) {
    logger.warn("Recovered orphaned review jobs", result);
  }
  return result;
}

async function tick(): Promise<void> {
  if (stopped || !isDbConnected()) return;
  if (activeTicks > 0 && Date.now() - tickStartedAt < TICK_WATCHDOG_MS) return;
  if (activeTicks > 0) {
    logger.warn("Worker tick watchdog: previous tick still running; starting a concurrent tick",
      { activeTicks, tickAgeMs: Date.now() - tickStartedAt });
  }
  activeTicks++;
  tickStartedAt = Date.now();
  try {
    if (Date.now() - lastRecoveryAt >= RECOVERY_INTERVAL_MS) {
      lastRecoveryAt = Date.now();
      await recoverOrphanedJobs().catch((err: unknown) =>
        logger.warn("Orphaned-job recovery failed; will retry",
          { message: err instanceof Error ? err.message : String(err) }));
    }
    await Promise.all(Array.from({ length: WORKER_CONCURRENCY }, () => lane()));
  } finally { activeTicks--; }
}

export function startWorker(): void {
  stopped = false;
  timer = setInterval(() => { void tick(); }, 3000);
  // Startup recovery first: jobs orphaned by the previous instance
  // (cold start / deploy) must not wait for lock expiry.
  lastRecoveryAt = 0;
  void tick();
  logger.info("Review worker started", { workerId });
}

/** Stop claiming new jobs and wait (bounded) for the in-flight job to finish. */
export async function stopWorker(timeoutMs = 25000): Promise<void> {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  const deadline = Date.now() + timeoutMs;
  while (activeTicks > 0 && Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  if (activeTicks > 0) logger.warn("Worker stop timed out with a job still in flight", { workerId });
}
