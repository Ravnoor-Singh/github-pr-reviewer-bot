
import mongoose from "mongoose";
import { connectDb, disconnectDb, isDbConnected } from "../config/db";
import { User } from "../models/User";
import { Repository } from "../models/Repository";
import { ReviewJob } from "../models/ReviewJob";
import { ReviewRun } from "../models/ReviewRun";
import { ReviewComment } from "../models/ReviewComment";
import { sha256Hex } from "../utils/crypto";
import { logger } from "../utils/logger";

const DEMO_REPOS = [
  { githubRepoId: 900001, ownerLogin: "demo-org", name: "payments-api", isPrivate: true },
  { githubRepoId: 900002, ownerLogin: "demo-org", name: "web-dashboard", isPrivate: false },
  { githubRepoId: 900003, ownerLogin: "demo-org", name: "auth-service", isPrivate: true },
];
const REVIEWS = [
  { repo: 0, pr: 42, title: "Add Stripe webhook handler", author: "priya-dev", risk: 72,
    summary: "Webhook handler lacks signature verification on one route and retries can double-charge. Two critical findings need fixing before merge.",
    changelog: "- feat(payments): Stripe webhook handler with idempotent processing",
    comments: [
      { filePath: "src/webhooks/stripe.ts", line: 18, severity: "critical" as const, category: "security",
        title: "Missing signature verification", body: "The raw body is parsed before verifying the Stripe signature, so forged events are accepted.",
        suggestion: "const event = stripe.webhooks.constructEvent(rawBody, sig, secret);" },
      { filePath: "src/webhooks/stripe.ts", line: 44, severity: "warning" as const, category: "correctness",
        title: "Retry can double-process", body: "No idempotency key check before charging; Stripe retries will re-run this block.", suggestion: null },
    ] },
  { repo: 1, pr: 128, title: "Virtualize reviews table", author: "arjun-codes", risk: 25,
    summary: "Solid performance improvement. One suggestion on memoising row renderers.",
    changelog: "- perf(dashboard): virtualize reviews table for large lists",
    comments: [
      { filePath: "src/components/ReviewsTable.tsx", line: 61, severity: "suggestion" as const, category: "performance",
        title: "Memoise row renderer", body: "Row component re-renders on every scroll tick; wrap it in React.memo.", suggestion: null },
    ] },
  { repo: 2, pr: 17, title: "Rotate refresh tokens", author: "priya-dev", risk: 48,
    summary: "Token rotation is correct, but the old token stays valid for 60 seconds longer than intended.",
    changelog: "- feat(auth): refresh-token rotation with reuse detection",
    comments: [
      { filePath: "src/tokens/rotate.ts", line: 33, severity: "warning" as const, category: "security",
        title: "Grace window too long", body: "Revoked tokens remain accepted for 60s; shrink to 10s or revoke immediately on reuse.", suggestion: null },
    ] },
];

async function seed(): Promise<void> {
  await connectDb();
  if (!isDbConnected()) throw new Error("MONGODB_URI required to seed demo data");
  const demoUser = await User.findOneAndUpdate({ githubId: 900000 }, { $set: {
    githubLogin: "demo", displayName: "Demo Guest", role: "demo", isDemo: true } },
    { upsert: true, new: true });
  const repos = [];
  for (const r of DEMO_REPOS) {
    repos.push(await Repository.findOneAndUpdate({ ownerId: demoUser._id, githubRepoId: r.githubRepoId },
      { $set: { ...r, fullName: `${r.ownerLogin}/${r.name}`, defaultBranch: "main",
        htmlUrl: `https://github.com/${r.ownerLogin}/${r.name}`, isConnected: true,
        reviewEnabled: true, webhookStatus: "active", isDemo: true } }, { upsert: true, new: true }));
  }
  for (const [i, rev] of REVIEWS.entries()) {
    const repo = repos[rev.repo]!;
    const headSha = sha256Hex(`demo-${rev.pr}`).slice(0, 40);
    const job = await ReviewJob.findOneAndUpdate(
      { dedupeKey: sha256Hex(`demo-job-${rev.pr}`) },
      { $set: { repositoryId: repo._id, ownerId: demoUser._id, prNumber: rev.pr, prTitle: rev.title,
        headSha, trigger: "webhook", prAction: "opened", status: "succeeded", attempts: 1,
        completedAt: new Date(), isDemo: true } }, { upsert: true, new: true });
    const counts = { critical: 0, warning: 0, suggestion: 0, total: rev.comments.length };
    for (const c of rev.comments) counts[c.severity]++;
    const run = await ReviewRun.findOneAndUpdate({ jobId: job._id }, { $set: {
      repositoryId: repo._id, ownerId: demoUser._id, repoFullName: repo.fullName, prNumber: rev.pr,
      prTitle: rev.title, prAuthorLogin: rev.author, prUrl: `${repo.htmlUrl}/pull/${rev.pr}`,
      baseRef: "main", headRef: `feature/pr-${rev.pr}`, headSha, trigger: "webhook",
      status: "completed", summary: rev.summary, changelog: rev.changelog, riskScore: rev.risk,
      counts, filesReviewed: 4 + i, filesSkipped: 1, additions: 120 + i * 40, deletions: 30 + i * 10,
      llmProvider: "gemini", llmModel: "gemini-2.0-flash", promptVersion: "v1",
      cacheHits: i, cacheMisses: 2, tokensSaved: i * 4200, durationMs: 8000 + i * 3000,
      startedAt: new Date(Date.now() - (i + 1) * 864e5), completedAt: new Date(Date.now() - (i + 1) * 864e5 + 9000),
      isDemo: true } }, { upsert: true, new: true });
    await ReviewComment.deleteMany({ reviewRunId: run._id });
    await ReviewComment.insertMany(rev.comments.map((c) => ({ ...c, reviewRunId: run._id,
      repositoryId: repo._id, ownerId: demoUser._id, isPosted: true, isDemo: true })));
  }
  logger.info("Demo data seeded", { repos: repos.length, reviews: REVIEWS.length });
  await disconnectDb();
  await mongoose.disconnect().catch(() => undefined);
}
seed().catch((err: unknown) => {
  logger.error("Seed failed", { message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
