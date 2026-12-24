import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { Types } from "mongoose";
import { createApp } from "../src/app";
import { signSession, type AuthUser } from "../src/middleware/auth";
import { Repository } from "../src/models/Repository";
import { ReviewRun } from "../src/models/ReviewRun";
import { ReviewComment } from "../src/models/ReviewComment";
import { ReviewJob } from "../src/models/ReviewJob";
import { User } from "../src/models/User";
import { fakeQuery, matchesFilter } from "./helpers";

const OWNER_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const OWNER_B = "bbbbbbbbbbbbbbbbbbbbbbbb";
const REPO_A = "111111111111111111111111";
const REPO_B = "222222222222222222222222";
const REPO_DEMO = "333333333333333333333333";
const RUN_A = "444444444444444444444444";
const RUN_B = "555555555555555555555555";
const RUN_DEMO = "666666666666666666666666";

const userA: AuthUser = { id: OWNER_A, githubLogin: "alice", role: "user", isDemo: false };
const demoUser: AuthUser = { id: "demo", githubLogin: "demo", role: "demo", isDemo: true };
const cookieFor = (user: AuthUser) => `session=${signSession(user)}`;

function makeRepo(id: string, ownerId: string, isDemo = false): any {
  const repo: any = {
    _id: id,
    ownerId,
    githubRepoId: 1000 + Number(id[0]),
    ownerLogin: "acme",
    name: `repo-${id[0]}`,
    fullName: `acme/repo-${id[0]}`,
    isPrivate: false,
    defaultBranch: "main",
    htmlUrl: "https://github.com/acme/repo",
    isConnected: true,
    reviewEnabled: true,
    webhookId: null,
    webhookStatus: "active",
    lastWebhookAt: null,
    rules: { autoReview: true },
    stats: { totalRuns: 1, completedRuns: 1, totalComments: 1, criticalCount: 0, lastRunAt: null },
    isDemo,
  };
  repo.save = vi.fn(async () => repo);
  repo.toObject = () => ({ ...repo });
  return repo;
}

function makeRun(id: string, ownerId: string, repositoryId: string, isDemo = false): any {
  return {
    _id: id,
    repositoryId,
    ownerId,
    repoFullName: "acme/repo",
    prNumber: 7,
    prTitle: "A change",
    prAuthorLogin: "alice",
    prUrl: "https://github.com/acme/repo/pull/7",
    baseRef: "main",
    headRef: "feature",
    headSha: "abc123",
    status: "completed",
    summary: "Summary",
    changelog: "### Changed",
    riskScore: 10,
    counts: { critical: 1, warning: 0, suggestion: 0, total: 1 },
    filesReviewed: 1,
    filesSkipped: 0,
    additions: 3,
    deletions: 1,
    cacheHits: 2,
    cacheMisses: 1,
    tokensSaved: 100,
    durationMs: 1200,
    diff: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    isDemo,
  };
}

let repos: any[];
let runs: any[];
let comments: any[];
let createdJobs: any[];

beforeEach(() => {
  repos = [makeRepo(REPO_A, OWNER_A), makeRepo(REPO_B, OWNER_B), makeRepo(REPO_DEMO, OWNER_A, true)];
  runs = [
    makeRun(RUN_A, OWNER_A, REPO_A),
    makeRun(RUN_B, OWNER_B, REPO_B),
    makeRun(RUN_DEMO, OWNER_A, REPO_DEMO, true),
  ];
  comments = [
    {
      _id: "777777777777777777777777",
      reviewRunId: RUN_A,
      filePath: "src/a.ts",
      line: 3,
      severity: "critical",
      category: "bug",
      title: "Bug",
      body: "Details",
      suggestion: null,
    },
  ];
  createdJobs = [];

  vi.spyOn(Repository, "find").mockImplementation(((filter: any) =>
    fakeQuery(repos.filter((r) => matchesFilter(r, filter)))) as any);
  vi.spyOn(Repository, "findOne").mockImplementation(((filter: any) =>
    fakeQuery(repos.find((r) => matchesFilter(r, filter)) ?? null)) as any);
  vi.spyOn(Repository, "findById").mockImplementation(((id: any) =>
    fakeQuery(repos.find((r) => String(r._id) === String(id)) ?? null)) as any);
  vi.spyOn(Repository, "findOneAndUpdate").mockImplementation(((filter: any, update: any) => {
    const repo = repos.find((r) => matchesFilter(r, filter));
    if (repo) {
      for (const [key, value] of Object.entries(update.$set ?? {})) {
        const [head, tail] = key.split(".");
        if (tail) repo[head!][tail] = value;
        else repo[key] = value;
      }
    }
    return fakeQuery(repo ?? null);
  }) as any);

  vi.spyOn(ReviewRun, "find").mockImplementation(((filter: any) =>
    fakeQuery(runs.filter((r) => matchesFilter(r, filter)))) as any);
  vi.spyOn(ReviewRun, "findOne").mockImplementation(((filter: any) =>
    fakeQuery(runs.find((r) => matchesFilter(r, filter)) ?? null)) as any);
  vi.spyOn(ReviewRun, "countDocuments").mockImplementation((async (filter: any) =>
    runs.filter((r) => matchesFilter(r, filter)).length) as any);
  vi.spyOn(ReviewComment, "find").mockImplementation(((filter: any) =>
    fakeQuery(comments.filter((c) => matchesFilter(c, filter)))) as any);
  vi.spyOn(ReviewJob, "findOne").mockImplementation(((filter: any) =>
    fakeQuery(
      createdJobs.find(
        (j) =>
          String(j.repositoryId) === String(filter.repositoryId) &&
          j.prNumber === filter.prNumber &&
          j.headSha === filter.headSha &&
          (filter.status?.$in ?? [j.status]).includes(j.status),
      ) ?? null,
    )) as any);
  // Analytics now aggregates in Mongo; emulate the two pipelines over the
  // in-memory runs, honouring the $match scope the controller builds.
  vi.spyOn(ReviewRun, "aggregate").mockImplementation((async (pipeline: any[]) => {
    const match = pipeline[0]?.$match ?? {};
    // Emulate Mongo type strictness: aggregate $match does not cast, so a
    // string ownerId never equals the stored ObjectId (the all-zeros bug).
    const scoped = "ownerId" in match && !(match.ownerId instanceof Types.ObjectId)
      ? []
      : runs.filter((r) => matchesFilter(r, match));
    const isTotals = pipeline.some((stage) => stage.$group?._id === null);
    if (isTotals) {
      if (scoped.length === 0) return [];
      const sum = (fn: (r: any) => number) => scoped.reduce((a, r) => a + fn(r), 0);
      return [
        {
          totalReviews: scoped.length,
          critical: sum((r) => r.counts.critical),
          warning: sum((r) => r.counts.warning),
          suggestion: sum((r) => r.counts.suggestion),
          hits: sum((r) => r.cacheHits),
          misses: sum((r) => r.cacheMisses),
          tokensSaved: sum((r) => r.tokensSaved),
          durationSum: sum((r) => r.durationMs ?? 0),
        },
      ];
    }
    const byDay = new Map<string, any>();
    for (const r of scoped) {
      const day = r.createdAt.toISOString().slice(0, 10);
      const entry = byDay.get(day) ?? { _id: day, critical: 0, warning: 0, suggestion: 0 };
      entry.critical += r.counts.critical;
      entry.warning += r.counts.warning;
      entry.suggestion += r.counts.suggestion;
      byDay.set(day, entry);
    }
    return [...byDay.values()].sort((a, b) => b._id.localeCompare(a._id));
  }) as any);
  vi.spyOn(ReviewJob, "create").mockImplementation((async (doc: any) => {
    const job = { _id: "888888888888888888888888", status: "queued", ...doc };
    createdJobs.push(job);
    return job;
  }) as any);
  vi.spyOn(User, "findById").mockImplementation(((id: any) =>
    fakeQuery(
      String(id) === OWNER_A
        ? {
            _id: OWNER_A,
            githubLogin: "alice",
            displayName: "Alice",
            email: "alice@example.com",
            avatarUrl: null,
            role: "user",
            isDemo: false,
          }
        : null,
    )) as any);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const app = createApp();

describe("authentication boundary", () => {
  it.each([
    ["GET", "/api/auth/me"],
    ["GET", "/api/repos"],
    ["GET", "/api/reviews"],
    ["GET", `/api/reviews/${RUN_A}`],
    ["GET", "/api/analytics/overview"],
    ["PATCH", `/api/repos/${REPO_A}`],
    ["DELETE", `/api/repos/${REPO_A}`],
    ["POST", `/api/reviews/${RUN_A}/rerun`],
  ])("%s %s without a session cookie is 401", async (method, path) => {
    const res = await request(app)[method.toLowerCase() as "get"](path).send({});
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
  });

  it("rejects a forged session cookie", async () => {
    const res = await request(app).get("/api/repos").set("Cookie", "session=not-a-real-jwt");
    expect(res.status).toBe(401);
  });

  it("GET /api/health is public", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("ok");
  });

  it("unknown routes are 404", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });

  it("demo login issues a read-only demo session", async () => {
    const res = await request(app).post("/api/auth/demo");
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ githubLogin: "demo", isDemo: true, role: "demo" });
    expect(String(res.headers["set-cookie"])).toContain("session=");
  });

  it("allows cross-site mutations from the exact client origin (vercel -> render)", async () => {
    const res = await request(app).post("/api/auth/demo")
      .set("Origin", "http://localhost:5173").set("Sec-Fetch-Site", "cross-site");
    expect(res.status).toBe(200);
  });

  it("rejects cross-site mutations from any other origin", async () => {
    const res = await request(app).post("/api/auth/demo")
      .set("Origin", "https://evil.example").set("Sec-Fetch-Site", "cross-site");
    expect(res.status).toBe(403);
  });

  it("GET /api/auth/me returns the signed-in user", async () => {
    const res = await request(app).get("/api/auth/me").set("Cookie", cookieFor(userA));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: OWNER_A, githubLogin: "alice", isDemo: false });
  });
});

describe("demo workspace is read-only (403 on writes)", () => {
  const demo = () => cookieFor(demoUser);

  it("blocks connecting a repo", async () => {
    const res = await request(app).post("/api/repos/gh-123/connect").set("Cookie", demo());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("FORBIDDEN");
  });

  it("blocks patching a repo", async () => {
    const res = await request(app)
      .patch(`/api/repos/${REPO_DEMO}`)
      .set("Cookie", demo())
      .send({ reviewEnabled: false });
    expect(res.status).toBe(403);
  });

  it("blocks disconnecting a repo", async () => {
    const res = await request(app).delete(`/api/repos/${REPO_DEMO}`).set("Cookie", demo());
    expect(res.status).toBe(403);
  });

  it("blocks re-running a review and creates no job", async () => {
    const res = await request(app).post(`/api/reviews/${RUN_DEMO}/rerun`).set("Cookie", demo());
    expect(res.status).toBe(403);
    expect(createdJobs).toHaveLength(0);
  });

  it("still allows demo reads, scoped to demo data", async () => {
    const reposRes = await request(app).get("/api/repos").set("Cookie", demo());
    expect(reposRes.status).toBe(200);
    expect(reposRes.body.data.map((r: any) => r.id)).toEqual([REPO_DEMO]);

    const reviewsRes = await request(app).get("/api/reviews").set("Cookie", demo());
    expect(reviewsRes.status).toBe(200);
    expect(reviewsRes.body.data.map((r: any) => r.id)).toEqual([RUN_DEMO]);
  });
});

describe("invalid ObjectId params are 400", () => {
  const auth = () => cookieFor(userA);

  it.each([
    ["PATCH", "/api/repos/not-an-id", { reviewEnabled: true }],
    ["DELETE", "/api/repos/not-an-id", undefined],
    ["GET", "/api/reviews/not-an-id", undefined],
    ["POST", "/api/reviews/not-an-id/rerun", undefined],
    ["GET", "/api/reviews/123", undefined],
  ])("%s %s -> 400", async (method, path, body) => {
    const res = await request(app)[method.toLowerCase() as "get"](path)
      .set("Cookie", auth())
      .send(body ?? {});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BAD_REQUEST");
  });

  it("rejects an empty patch body and bad query params with 400", async () => {
    const patch = await request(app).patch(`/api/repos/${REPO_A}`).set("Cookie", auth()).send({});
    expect(patch.status).toBe(400);

    const badLimit = await request(app).get("/api/reviews?limit=0").set("Cookie", auth());
    expect(badLimit.status).toBe(400);

    const badSeverity = await request(app).get("/api/reviews?severity=blocker").set("Cookie", auth());
    expect(badSeverity.status).toBe(400);
  });
});

describe("ownership boundary", () => {
  const auth = () => cookieFor(userA);

  it("owner can patch their own repo", async () => {
    const res = await request(app)
      .patch(`/api/repos/${REPO_A}`)
      .set("Cookie", auth())
      .send({ reviewEnabled: false });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: REPO_A, reviewEnabled: false });
  });

  it("owner cannot patch another user's repo (404, unchanged)", async () => {
    const res = await request(app)
      .patch(`/api/repos/${REPO_B}`)
      .set("Cookie", auth())
      .send({ reviewEnabled: false });
    expect(res.status).toBe(404);
    expect(repos.find((r) => r._id === REPO_B).reviewEnabled).toBe(true);
  });

  it("owner cannot disconnect another user's repo", async () => {
    const res = await request(app).delete(`/api/repos/${REPO_B}`).set("Cookie", auth());
    expect(res.status).toBe(404);
    expect(repos.find((r) => r._id === REPO_B).isConnected).toBe(true);
  });

  it("owner can read their own review with comments", async () => {
    const res = await request(app).get(`/api/reviews/${RUN_A}`).set("Cookie", auth());
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(RUN_A);
    expect(res.body.data.comments).toHaveLength(1);
    expect(res.body.data.comments[0]).toMatchObject({ severity: "critical", line: 3 });
  });

  it("owner cannot read another user's review", async () => {
    const res = await request(app).get(`/api/reviews/${RUN_B}`).set("Cookie", auth());
    expect(res.status).toBe(404);
  });

  it("a real user cannot read demo reviews and vice versa", async () => {
    const asUser = await request(app).get(`/api/reviews/${RUN_DEMO}`).set("Cookie", auth());
    expect(asUser.status).toBe(404);
    const asDemo = await request(app)
      .get(`/api/reviews/${RUN_A}`)
      .set("Cookie", cookieFor(demoUser));
    expect(asDemo.status).toBe(404);
  });

  it("review list is scoped to the owner", async () => {
    const res = await request(app).get("/api/reviews").set("Cookie", auth());
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: any) => r.id)).toEqual([RUN_A]);
    expect(res.body.total).toBe(1);
  });

  it("owner can re-run their own review (202 + job queued)", async () => {
    const res = await request(app).post(`/api/reviews/${RUN_A}/rerun`).set("Cookie", auth());
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe("queued");
    expect(createdJobs).toHaveLength(1);
    expect(createdJobs[0]).toMatchObject({ ownerId: OWNER_A, trigger: "manual" });
  });

  it("rerun is blocked while a fresh job is already queued", async () => {
    createdJobs.push({ _id: "999999999999999999999999", repositoryId: REPO_A, prNumber: 7,
      headSha: "abc123", status: "queued", createdAt: new Date(), updatedAt: new Date(),
      availableAt: new Date() });
    const res = await request(app).post(`/api/reviews/${RUN_A}/rerun`).set("Cookie", auth());
    expect(res.status).toBe(409);
  });

  it("rerun revives a job stuck queued >5min instead of blocking forever", async () => {
    const stale = new Date(Date.now() - 8 * 60 * 1000);
    const stuck: any = { _id: "999999999999999999999999", repositoryId: REPO_A, prNumber: 7,
      headSha: "abc123", status: "queued", attempts: 3, createdAt: stale, updatedAt: stale,
      availableAt: stale, lockedBy: "dead-worker", heartbeatAt: null };
    createdJobs.push(stuck);
    vi.spyOn(ReviewJob, "findOneAndUpdate").mockImplementation(((filter: any, update: any) => {
      if (String(filter._id) === stuck._id && filter.status === stuck.status) {
        Object.assign(stuck, update.$set);
        return fakeQuery(stuck);
      }
      return fakeQuery(null);
    }) as any);
    const res = await request(app).post(`/api/reviews/${RUN_A}/rerun`).set("Cookie", auth());
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ jobId: stuck._id, status: "queued", revived: true });
    expect(stuck.attempts).toBe(0);
    expect(stuck.lockedBy).toBeNull();
    expect(stuck.availableAt.getTime()).toBeGreaterThan(stale.getTime());
  });

  it("analytics are scoped to the owner (demo sees only demo totals)", async () => {
    const asUser = await request(app).get("/api/analytics/overview").set("Cookie", auth());
    expect(asUser.status).toBe(200);
    expect(asUser.body.data).toMatchObject({
      totalReviews: 1,
      criticalCount: 1,
      tokensSaved: 100,
    });
    expect(asUser.body.data.cacheHitRate).toBeCloseTo(2 / 3);

    const asDemo = await request(app)
      .get("/api/analytics/overview")
      .set("Cookie", cookieFor(demoUser));
    expect(asDemo.status).toBe(200);
    expect(asDemo.body.data.totalReviews).toBe(1);
  });

  it("owner cannot re-run another user's review", async () => {
    const res = await request(app).post(`/api/reviews/${RUN_B}/rerun`).set("Cookie", auth());
    expect(res.status).toBe(404);
    expect(createdJobs).toHaveLength(0);
  });
  it("analytics for a user with no reviews is a zeroed object, never null", async () => {
    runs = [];
    const res = await request(app).get("/api/analytics/overview").set("Cookie", auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ totalReviews: 0, criticalCount: 0, warningCount: 0,
      suggestionCount: 0, cacheHitRate: 0, tokensSaved: 0, avgLatencyMs: 0, trend: [] });
  });

  it("repo stats/rules are always objects (null stats cannot crash the client)", async () => {
    repos.find((r) => r._id === REPO_DEMO).stats = null;
    repos.find((r) => r._id === REPO_DEMO).rules = null;
    const res = await request(app).get("/api/repos").set("Cookie", cookieFor(demoUser));
    expect(res.status).toBe(200);
    expect(res.body.data[0].stats).toEqual({ totalReviews: 0, criticalCount: 0,
      warningCount: 0, suggestionCount: 0, lastReviewAt: null });
    expect(res.body.data[0].rules).toMatchObject({ autoReview: true, maxFilesPerReview: 50 });
  });

});
