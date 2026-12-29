import { Request, Response } from "express";
import { ReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { ReviewJob } from "../models/ReviewJob";
import { Repository } from "../models/Repository";
import { User } from "../models/User";
import { decryptToken, sha256Hex } from "../utils/crypto";
import { ApiError, badGateway, badRequest, conflict, notFound } from "../utils/errors";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { getPr, getBranchHead, getFileContent, updateFileContent } from "../services/github";
import { LlmHttpError, serverLlmConfig, type LlmConfig } from "../services/aiReviewer";
import { assertFixableFile, applySnippet, generateFix } from "../services/autoFix";

/**
 * Auto-fix flow: preview generates + validates a snippet replacement and
 * writes NOTHING; apply re-checks the PR head and file blob against the
 * preview, then commits to the PR head branch with the user's own token.
 * Owner-only and demo-blocked like every other mutation.
 */
/**
 * Upstream failures (GitHub / LLM) must reach the user as a clear 502 with
 * the cause, never as a bare "Internal server error" — the first live
 * auto-fix attempt failed exactly that way and was undiagnosable from the UI.
 * Messages stay generic: provider bodies can echo config, so only the
 * status and which service failed are surfaced; detail goes to the log.
 */
async function upstream<T>(service: "GitHub" | "AI provider", step: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    logger.error("Auto-fix upstream failure", { service, step, message });
    if (err instanceof LlmHttpError) {
      throw badGateway(err.status === 429
        ? "AI provider rate limit / quota hit (429) — thodi der baad try karo, ya Settings mein apni API key lagao"
        : `AI provider ne error diya (${err.status}) — Settings mein LLM key/model check karo, phir try karo`);
    }
    const gh = /GitHub API (\d+)/.exec(message);
    if (gh) {
      throw badGateway(gh[1] === "404"
        ? "GitHub par PR ya file nahi mili (404) — PR band/merge ho gaya ho ya file hat gayi ho toh auto-fix nahi chalega"
        : `GitHub API ne error diya (${gh[1]}) — thodi der baad try karo`);
    }
    if (/No LLM API key/.test(message)) {
      throw badGateway("Server par LLM API key configured nahi hai — Settings mein apni key lagao");
    }
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    const detail = [err instanceof Error ? err.name : "", cause?.code ?? "", cause?.message ?? ""]
      .filter(Boolean).join(" ").slice(0, 120);
    throw badGateway(`${service} se jawab nahi aaya (${step}${detail ? `: ${detail}` : ""}) — thodi der baad try karo`);
  }
}

async function loadFixContext(req: Request) {
  const run = await ReviewRun.findOne({ _id: req.params["reviewId"], ownerId: req.user!.id, isDemo: false })
    .select("repositoryId prNumber prTitle headRef").lean();
  if (!run) throw notFound("Review not found");
  const comment = await ReviewComment.findOne({
    _id: req.params["commentId"], reviewRunId: run._id, ownerId: req.user!.id, isDemo: false }).lean();
  if (!comment) throw notFound("Finding not found");
  if (comment.severity !== "critical") {
    throw badRequest("Auto-fix is only available for critical findings");
  }
  if (comment.fixStatus === "applied") {
    throw conflict("This finding was already auto-fixed");
  }
  const repo = await Repository.findOne({ _id: run.repositoryId, ownerId: req.user!.id, isDemo: false })
    .select("ownerLogin name fullName isConnected").lean();
  if (!repo) throw notFound("Repository not found");
  if (!repo.isConnected) throw conflict("Repository is disconnected");
  const owner = await User.findById(req.user!.id)
    .select("+githubAccessToken +llmApiKey llmProvider llmModel").lean();
  if (!owner?.githubAccessToken) throw conflict("GitHub token missing — reconnect GitHub");
  const token = decryptToken(owner.githubAccessToken);
  // Same BYOK-first resolution as the review worker.
  let llmConfig: LlmConfig = serverLlmConfig();
  if (owner.llmApiKey && owner.llmProvider && owner.llmModel) {
    try {
      llmConfig = { provider: owner.llmProvider, model: owner.llmModel,
        apiKey: decryptToken(owner.llmApiKey),
        fallbackModel: owner.llmProvider === "gemini" ? env.LLM_FALLBACK_MODEL : null };
    } catch {
      logger.warn("BYOK key could not be decrypted; using server LLM key", { ownerId: req.user!.id });
    }
  }
  // Two review kinds: PR reviews (prNumber > 0) commit to the PR head
  // branch; push reviews (prNumber === 0, default-branch pushes only)
  // commit straight to that branch. The first live attempt hit a push
  // review and died on getPr(0) — both kinds must work.
  let target: { branch: string; headSha: string };
  if (run.prNumber > 0) {
    const pr = await upstream("GitHub", "load pull request", () => getPr(token, repo.ownerLogin, repo.name, run.prNumber));
    if (pr.state !== "open") throw conflict("Pull request is not open");
    // Committing needs write access to the head branch: fork PRs are out.
    if (!pr.head.repo || pr.head.repo.full_name !== repo.fullName) {
      throw conflict("Auto-fix cannot commit to a fork pull request — apply the fix manually");
    }
    target = { branch: pr.head.ref, headSha: pr.head.sha };
  } else {
    const branch = run.headRef;
    const headSha = await upstream("GitHub", "load branch", () =>
      getBranchHead(token, repo.ownerLogin, repo.name, branch));
    target = { branch, headSha };
  }
  return { run, comment, repo, token, llmConfig, target };
}

export async function previewFix(req: Request, res: Response): Promise<void> {
  const { comment, repo, token, llmConfig, target } = await loadFixContext(req);
  const file = await upstream("GitHub", "fetch file", () =>
    getFileContent(token, repo.ownerLogin, repo.name, comment.filePath, target.headSha));
  assertFixableFile(file.content, file.size);
  const proposal = await upstream("AI provider", "generate fix", () => generateFix(llmConfig, {
    filePath: comment.filePath, line: comment.line, title: comment.title,
    body: comment.body, suggestion: comment.suggestion, fileContent: file.content,
  }));
  await ReviewComment.updateOne({ _id: comment._id }, { $set: { fixStatus: "previewed" } });
  res.json({ data: {
    commentId: String(comment._id), filePath: comment.filePath, line: comment.line,
    title: comment.title, explanation: proposal.explanation,
    originalSnippet: proposal.originalSnippet, fixedSnippet: proposal.fixedSnippet,
    headRef: target.branch, headSha: target.headSha, fileSha: file.sha,
  } });
}

export async function applyFix(req: Request, res: Response): Promise<void> {
  const body = req.body as { originalSnippet: string; fixedSnippet: string;
    headSha: string; fileSha: string };
  const { run, comment, repo, token, target } = await loadFixContext(req);
  if (target.headSha !== body.headSha) {
    throw conflict("Branch preview ke baad badal gayi hai — naya fix preview banao");
  }
  const file = await upstream("GitHub", "fetch file", () =>
    getFileContent(token, repo.ownerLogin, repo.name, comment.filePath, target.headSha));
  if (file.sha !== body.fileSha) {
    throw conflict("The file changed since the preview — regenerate the fix preview");
  }
  assertFixableFile(file.content, file.size);
  // Throws a clear 400 when the snippet no longer matches exactly once.
  const updated = applySnippet(file.content, body.originalSnippet, body.fixedSnippet);
  const title = comment.title.replace(/\s+/g, " ").trim().slice(0, 100);
  let commit: { commitSha: string; commitUrl: string };
  try {
    commit = await upstream("GitHub", "commit fix", () =>
      updateFileContent(token, repo.ownerLogin, repo.name, comment.filePath, {
      message: `fix: ${title} (ReviewBot auto-fix)`,
        content: updated, sha: file.sha, branch: target.branch,
      }));
  } catch (err) {
    await ReviewComment.updateOne({ _id: comment._id }, { $set: { fixStatus: "failed" } })
      .catch(() => undefined);
    // GitHub 409/422 here means the branch moved under us: same remedy.
    if (err instanceof ApiError && err.status === 502 && /\((409|422)\)/.test(err.message)) {
      throw conflict("Branch preview ke baad badal gayi hai — naya fix preview banao");
    }
    throw err;
  }
  const fixedAt = new Date();
  await ReviewComment.updateOne({ _id: comment._id },
    { $set: { fixStatus: "applied", fixCommitSha: commit.commitSha, fixedAt } });
  // Re-review the new head commit so the verdict reflects the fix. The push
  // webhook may enqueue its own job too; a duplicate-key clash just means a
  // review for this commit is already queued.
  let reReviewQueued = false;
  try {
    await ReviewJob.create({ repositoryId: run.repositoryId, ownerId: req.user!.id,
      prNumber: run.prNumber, prTitle: run.prTitle, headSha: commit.commitSha,
      trigger: "manual", prAction: "manual", priority: 10,
      dedupeKey: sha256Hex(`${run.repositoryId}:${run.prNumber}:${commit.commitSha}:manual`) });
    reReviewQueued = true;
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) {
      logger.warn("Auto-fix re-review enqueue failed", { commentId: String(comment._id) });
    } else {
      reReviewQueued = true;
    }
  }
  logger.info("Auto-fix applied", { commentId: String(comment._id),
    repo: repo.fullName, prNumber: run.prNumber, commitSha: commit.commitSha.slice(0, 7) });
  res.json({ data: {
    commentId: String(comment._id), fixStatus: "applied",
    fixCommitSha: commit.commitSha, commitUrl: commit.commitUrl,
    fixedAt, reReviewQueued,
  } });
}
