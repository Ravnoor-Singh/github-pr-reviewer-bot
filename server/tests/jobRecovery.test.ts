import { describe, it, expect, vi, afterEach } from "vitest";
import {
  STALE_JOB_MS,
  isStaleActiveJob,
  staleQueuedFilter,
  staleRunningFilter,
} from "../src/workers/jobRecovery";
import { recoverOrphanedJobs } from "../src/workers/reviewWorker";
import { ReviewJob } from "../src/models/ReviewJob";

const now = new Date("2026-12-24T16:10:00Z");
const minsAgo = (m: number) => new Date(now.getTime() - m * 60 * 1000);

describe("isStaleActiveJob", () => {
  it("fresh queued job is not stale; queued >5min unclaimed is stale", () => {
    expect(isStaleActiveJob({ status: "queued", createdAt: minsAgo(1), updatedAt: minsAgo(1), availableAt: minsAgo(1) }, now)).toBe(false);
    expect(isStaleActiveJob({ status: "queued", createdAt: minsAgo(8), updatedAt: minsAgo(8), availableAt: minsAgo(8) }, now)).toBe(true);
  });

  it("queued job waiting out a future retry backoff is not stale", () => {
    expect(isStaleActiveJob({ status: "queued", createdAt: minsAgo(30), updatedAt: minsAgo(30),
      availableAt: new Date(now.getTime() + 60_000) }, now)).toBe(false);
  });

  it("running job with a live heartbeat is not stale", () => {
    expect(isStaleActiveJob({ status: "running", lockedAt: minsAgo(20), heartbeatAt: minsAgo(1),
      lockExpiresAt: new Date(now.getTime() + STALE_JOB_MS) }, now)).toBe(false);
  });

  it("running job with silent heartbeat or expired lock is stale", () => {
    expect(isStaleActiveJob({ status: "running", lockedAt: minsAgo(20), heartbeatAt: minsAgo(6),
      lockExpiresAt: new Date(now.getTime() + 60_000) }, now)).toBe(true);
    expect(isStaleActiveJob({ status: "running", lockedAt: minsAgo(20), heartbeatAt: minsAgo(1),
      lockExpiresAt: minsAgo(1) }, now)).toBe(true);
    // Pre-heartbeat jobs (field absent) fall back to lockedAt.
    expect(isStaleActiveJob({ status: "running", lockedAt: minsAgo(9), heartbeatAt: null,
      lockExpiresAt: new Date(now.getTime() + 60_000) }, now)).toBe(true);
  });

  it("terminal/failed jobs are never stale-active", () => {
    for (const status of ["failed", "dead", "succeeded"]) {
      expect(isStaleActiveJob({ status, updatedAt: minsAgo(60) }, now)).toBe(false);
    }
  });
});

describe("recoverOrphanedJobs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("requeues orphaned running jobs and revives stale queued jobs", async () => {
    const calls: any[] = [];
    vi.spyOn(ReviewJob, "updateMany").mockImplementation((async (filter: any, update: any) => {
      calls.push({ filter, update });
      return { modifiedCount: filter.status === "running" ? 2 : 1 };
    }) as any);

    const result = await recoverOrphanedJobs(now);
    expect(result).toEqual({ requeued: 2, revived: 1 });
    expect(calls).toHaveLength(2);

    const running = calls.find((c) => c.filter.status === "running");
    expect(running.filter).toMatchObject({ isDemo: false, ...staleRunningFilter(now) });
    expect(running.update.$set).toMatchObject({
      status: "queued", lockedBy: null, lockExpiresAt: null, heartbeatAt: null, availableAt: now,
    });

    const queued = calls.find((c) => c.filter.status === "queued");
    expect(queued.filter).toMatchObject({ isDemo: false, ...staleQueuedFilter(now) });
    expect(queued.update.$set).toMatchObject({ availableAt: now, priority: 10 });
  });
});
