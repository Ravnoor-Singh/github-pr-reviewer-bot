import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "crypto";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { WebhookDelivery } from "../src/models/WebhookDelivery";
import { Repository } from "../src/models/Repository";
import { ReviewJob } from "../src/models/ReviewJob";
import { fakeObjectId, fakeQuery, matchesFilter } from "./helpers";

// In-memory stores standing in for Mongo collections.
let deliveries: Map<string, any>;
let jobs: any[];
let repos: any[];

function makeRepo(overrides: Record<string, any> = {}): any {
  return {
    _id: fakeObjectId(),
    ownerId: fakeObjectId(),
    githubRepoId: 12345,
    ownerLogin: "acme",
    name: "api",
    fullName: "acme/api",
    isConnected: true,
    reviewEnabled: true,
    isDemo: false,
    rules: { autoReview: true },
    lastWebhookAt: null,
    webhookStatus: "unknown",
    save: vi.fn(async function (this: any) {
      return this;
    }),
    ...overrides,
  };
}

beforeEach(() => {
  deliveries = new Map();
  jobs = [];
  repos = [makeRepo()];

  vi.spyOn(WebhookDelivery, "findOne").mockImplementation(((filter: any) =>
    fakeQuery(deliveries.get(filter.deliveryId) ?? null)) as any);
  vi.spyOn(WebhookDelivery, "create").mockImplementation((async (doc: any) => {
    if (deliveries.has(doc.deliveryId)) {
      // Mimic the unique index on deliveryId (atomic claim / dedupe).
      throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    }
    const delivery = { _id: fakeObjectId(), receivedAt: new Date(), ...doc };
    deliveries.set(doc.deliveryId, delivery);
    return delivery;
  }) as any);
  vi.spyOn(WebhookDelivery, "deleteOne").mockImplementation((async (filter: any) => {
    for (const [key, delivery] of deliveries) {
      if (String(delivery._id) === String(filter._id) && delivery.status === filter.status) {
        deliveries.delete(key);
        return { acknowledged: true, deletedCount: 1 };
      }
    }
    return { acknowledged: true, deletedCount: 0 };
  }) as any);
  vi.spyOn(WebhookDelivery, "updateOne").mockImplementation((async (filter: any, update: any) => {
    for (const delivery of deliveries.values()) {
      if (String(delivery._id) === String(filter._id)) Object.assign(delivery, update.$set);
    }
    return { acknowledged: true, modifiedCount: 1 };
  }) as any);

  vi.spyOn(Repository, "find").mockImplementation(((filter: any) =>
    fakeQuery(repos.filter((r) => matchesFilter(r, filter)))) as any);
  vi.spyOn(Repository, "updateMany").mockImplementation((async (filter: any, update: any) => {
    const ids: unknown[] = filter._id?.$in ?? [];
    for (const repo of repos) {
      if (ids.some((id) => String(id) === String(repo._id))) Object.assign(repo, update.$set);
    }
    return { acknowledged: true, modifiedCount: ids.length };
  }) as any);

  vi.spyOn(ReviewJob, "create").mockImplementation((async (doc: any) => {
    if (jobs.some((j) => j.dedupeKey === doc.dedupeKey)) {
      // Mimic the unique partial index on dedupeKey.
      throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    }
    const job = { _id: fakeObjectId(), status: "queued", ...doc };
    jobs.push(job);
    return job;
  }) as any);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const app = createApp();

function prPayload(overrides: Record<string, any> = {}): string {
  return JSON.stringify({
    action: "opened",
    pull_request: {
      number: 42,
      title: "Add feature",
      head: { sha: "0123456789abcdef0123456789abcdef01234567", ref: "feature" },
      base: { sha: "fedcba9876543210fedcba9876543210fedcba98", ref: "main" },
    },
    repository: { id: 12345, full_name: "acme/api" },
    ...overrides,
  });
}

function sign(raw: string): string {
  return "sha256=" + crypto.createHmac("sha256", env.GITHUB_WEBHOOK_SECRET!).update(raw).digest("hex");
}

function postWebhook(raw: string, headers: Record<string, string> = {}) {
  let req = request(app)
    .post("/api/webhooks/github")
    .set("Content-Type", "application/json")
    .set("x-github-event", "pull_request")
    .set("x-github-delivery", crypto.randomUUID());
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(raw);
}

describe("POST /api/webhooks/github", () => {
  it("accepts a validly signed PR event, queues a job and returns 202", async () => {
    const raw = prPayload();
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw) });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { enqueued: 1 } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      prNumber: 42,
      headSha: "0123456789abcdef0123456789abcdef01234567",
      baseSha: "fedcba9876543210fedcba9876543210fedcba98",
      trigger: "webhook",
      prAction: "opened",
    });
    expect(repos[0].webhookStatus).toBe("active");
    expect(repos[0].lastWebhookAt).toBeInstanceOf(Date);
    const [delivery] = [...deliveries.values()];
    expect(delivery.status).toBe("processed");
    expect(delivery.signatureValid).toBe(true);
  });

  it("rejects an invalid signature with 401 and records nothing", async () => {
    const raw = prPayload();
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw + "tampered") });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SIGNATURE");
    expect(deliveries.size).toBe(0);
    expect(jobs).toHaveLength(0);
  });

  it("rejects a missing signature with 401", async () => {
    const res = await postWebhook(prPayload());
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_SIGNATURE");
    expect(jobs).toHaveLength(0);
  });

  it("dedupes a redelivered webhook by delivery id", async () => {
    const raw = prPayload();
    const headers = { "x-hub-signature-256": sign(raw), "x-github-delivery": "delivery-1" };
    const first = await postWebhook(raw, headers);
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ data: { enqueued: 1 } });

    const second = await postWebhook(raw, headers);
    expect(second.status).toBe(202);
    expect(second.body).toEqual({ data: { duplicate: true } });
    expect(jobs).toHaveLength(1);
    expect(deliveries.size).toBe(1);
  });

  it("collapses a duplicate job for the same PR head SHA", async () => {
    const raw = prPayload();
    const headers = { "x-hub-signature-256": sign(raw) };
    await postWebhook(raw, headers);
    // Same payload, new delivery id (e.g. GitHub redelivery with fresh id).
    const res = await postWebhook(raw, headers);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { enqueued: 0 } });
    expect(jobs).toHaveLength(1);
  });

  it("ignores ping events with 202", async () => {
    const raw = JSON.stringify({ zen: "Keep it logically awesome." });
    const res = await postWebhook(raw, {
      "x-hub-signature-256": sign(raw),
      "x-github-event": "ping",
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { ignored: "ping" } });
    expect(jobs).toHaveLength(0);
  });

  it("ignores unsupported PR actions", async () => {
    const raw = prPayload({ action: "closed" });
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw) });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { ignored: "unsupported_action" } });
    expect(jobs).toHaveLength(0);
  });

  it("ignores events for unknown/disabled repositories", async () => {
    repos = [makeRepo({ reviewEnabled: false })];
    const raw = prPayload();
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw) });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { ignored: "unknown_or_disabled_repo" } });
    expect(jobs).toHaveLength(0);
  });

  it("does not queue when auto-review is off for the repo", async () => {
    repos = [makeRepo({ rules: { autoReview: false } })];
    const raw = prPayload();
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw) });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { ignored: "auto_review_disabled" } });
    expect(jobs).toHaveLength(0);
  });

  it("queues a review for a push to the default branch", async () => {
    const raw = JSON.stringify({
      ref: "refs/heads/main",
      after: "1111222233334444555566667777888899990000",
      repository: { id: 12345, full_name: "acme/api", default_branch: "main" },
    });
    const res = await postWebhook(raw, {
      "x-hub-signature-256": sign(raw),
      "x-github-event": "push",
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { enqueued: 1 } });
    expect(jobs[0]).toMatchObject({ prNumber: 0, headSha: "1111222233334444555566667777888899990000", prAction: "push" });
  });

  it("ignores pushes to non-default branches", async () => {
    const raw = JSON.stringify({
      ref: "refs/heads/feature-x",
      after: "1111222233334444555566667777888899990000",
      repository: { id: 12345, full_name: "acme/api", default_branch: "main" },
    });
    const res = await postWebhook(raw, {
      "x-hub-signature-256": sign(raw),
      "x-github-event": "push",
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { ignored: "non_default_branch" } });
    expect(jobs).toHaveLength(0);
  });

  it("returns 400 for a signed but non-JSON body", async () => {
    const raw = "this is not json";
    const res = await postWebhook(raw, { "x-hub-signature-256": sign(raw) });
    expect(res.status).toBe(400);
    expect(jobs).toHaveLength(0);
  });
});
