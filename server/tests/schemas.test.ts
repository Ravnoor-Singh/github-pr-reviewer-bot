import { describe, it, expect } from "vitest";
import {
  objectId,
  repoIdParam,
  reviewIdParam,
  patchRepoBody,
  reviewsQuery,
  webhookPrPayload,
  webhookPushPayload,
} from "../src/validators/schemas";
import { llmOutputSchema } from "../src/services/aiReviewer";

const VALID_ID = "507f1f77bcf86cd799439011";

describe("objectId", () => {
  it("accepts a 24-char hex id (either case)", () => {
    expect(objectId.safeParse(VALID_ID).success).toBe(true);
    expect(objectId.safeParse(VALID_ID.toUpperCase()).success).toBe(true);
  });

  it.each(["", "not-an-id", "507f1f77bcf86cd79943901", "507f1f77bcf86cd7994390111", "zzzzzzzzzzzzzzzzzzzzzzzz", "507f1f77 bcf86cd7994390"])(
    "rejects %j",
    (value) => {
      expect(objectId.safeParse(value).success).toBe(false);
    },
  );

  it("wraps into repo/review param schemas", () => {
    expect(repoIdParam.safeParse({ repoId: VALID_ID }).success).toBe(true);
    expect(repoIdParam.safeParse({ repoId: "nope" }).success).toBe(false);
    expect(reviewIdParam.safeParse({ reviewId: VALID_ID }).success).toBe(true);
    expect(reviewIdParam.safeParse({}).success).toBe(false);
  });
});

describe("patchRepoBody", () => {
  it("accepts toggling reviewEnabled", () => {
    expect(patchRepoBody.safeParse({ reviewEnabled: false }).success).toBe(true);
  });

  it("accepts a full rules update", () => {
    const result = patchRepoBody.safeParse({
      rules: {
        autoReview: true,
        postSummaryComment: false,
        postInlineComments: true,
        enabledSeverities: ["critical", "warning"],
        ignorePaths: ["dist/**"],
        maxFilesPerReview: 25,
        customInstructions: "Be strict about auth.",
        fallbackRules: null,
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects an empty update", () => {
    expect(patchRepoBody.safeParse({}).success).toBe(false);
  });

  it("rejects wrong types and out-of-range values", () => {
    expect(patchRepoBody.safeParse({ reviewEnabled: "yes" }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { enabledSeverities: [] } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { enabledSeverities: ["blocker"] } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { maxFilesPerReview: 0 } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { maxFilesPerReview: 201 } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { maxFilesPerReview: 2.5 } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { customInstructions: "x".repeat(2001) } }).success).toBe(false);
    expect(patchRepoBody.safeParse({ rules: { ignorePaths: Array(51).fill("a/**") } }).success).toBe(false);
  });
});

describe("reviewsQuery", () => {
  it("applies pagination defaults", () => {
    const result = reviewsQuery.parse({});
    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
  });

  it("coerces string pagination params", () => {
    const result = reviewsQuery.parse({ page: "3", limit: "50" });
    expect(result.page).toBe(3);
    expect(result.limit).toBe(50);
  });

  it("accepts valid filters", () => {
    expect(
      reviewsQuery.safeParse({ severity: "critical", status: "completed", repositoryId: VALID_ID }).success,
    ).toBe(true);
  });

  it("rejects invalid filters and pagination", () => {
    expect(reviewsQuery.safeParse({ severity: "blocker" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ status: "queued" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ repositoryId: "nope" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ page: "0" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ limit: "0" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ limit: "101" }).success).toBe(false);
    expect(reviewsQuery.safeParse({ page: "abc" }).success).toBe(false);
  });
});

describe("webhook payload schemas", () => {
  const prPayload = {
    action: "opened",
    pull_request: {
      number: 42,
      title: "Add feature",
      head: { sha: "0123456789abcdef0123456789abcdef01234567", ref: "feature" },
      base: { sha: "fedcba9876543210fedcba9876543210fedcba98", ref: "main" },
    },
    repository: { id: 12345, full_name: "acme/api" },
  };

  it("accepts a well-formed pull_request payload", () => {
    expect(webhookPrPayload.safeParse(prPayload).success).toBe(true);
  });

  it("rejects pull_request payloads missing required fields", () => {
    expect(webhookPrPayload.safeParse({ action: "opened" }).success).toBe(false);
    const noHeadSha = structuredClone(prPayload) as Record<string, any>;
    delete noHeadSha.pull_request.head.sha;
    expect(webhookPrPayload.safeParse(noHeadSha).success).toBe(false);
    const badRepoId = structuredClone(prPayload) as Record<string, any>;
    badRepoId.repository.id = "12345";
    expect(webhookPrPayload.safeParse(badRepoId).success).toBe(false);
  });

  it("accepts/rejects push payloads", () => {
    expect(
      webhookPushPayload.safeParse({
        ref: "refs/heads/main",
        after: "1111222233334444555566667777888899990000",
        repository: { id: 1, full_name: "acme/api", default_branch: "main" },
      }).success,
    ).toBe(true);
    expect(webhookPushPayload.safeParse({ ref: "refs/heads/main" }).success).toBe(false);
  });
});

describe("llmOutputSchema", () => {
  const valid = {
    summary: "Looks risky.",
    riskScore: 72,
    changelogEntry: "### Changed\n- Thing",
    comments: [
      {
        path: "src/a.ts",
        line: 12,
        severity: "critical",
        category: "security",
        message: "Hardcoded secret.",
        suggestedFix: "Read from env.",
      },
    ],
  };

  it("accepts a well-formed LLM review", () => {
    expect(llmOutputSchema.safeParse(valid).success).toBe(true);
    expect(llmOutputSchema.safeParse({ ...valid, comments: [] }).success).toBe(true);
  });

  it("rejects out-of-range risk scores", () => {
    expect(llmOutputSchema.safeParse({ ...valid, riskScore: 101 }).success).toBe(false);
    expect(llmOutputSchema.safeParse({ ...valid, riskScore: -1 }).success).toBe(false);
  });

  it("rejects invalid comments", () => {
    const bad = (patch: Record<string, unknown>) => ({
      ...valid,
      comments: [{ ...valid.comments[0], ...patch }],
    });
    expect(llmOutputSchema.safeParse(bad({ line: 0 })).success).toBe(false);
    expect(llmOutputSchema.safeParse(bad({ line: 1.5 })).success).toBe(false);
    expect(llmOutputSchema.safeParse(bad({ severity: "blocker" })).success).toBe(false);
    expect(llmOutputSchema.safeParse(bad({ category: "vibes" })).success).toBe(false);
    expect(llmOutputSchema.safeParse(bad({ message: "" })).success).toBe(false);
    expect(llmOutputSchema.safeParse(bad({ path: "" })).success).toBe(false);
  });

  it("rejects empty summary/changelog and >100 comments", () => {
    expect(llmOutputSchema.safeParse({ ...valid, summary: "" }).success).toBe(false);
    expect(llmOutputSchema.safeParse({ ...valid, changelogEntry: "" }).success).toBe(false);
    expect(
      llmOutputSchema.safeParse({ ...valid, comments: Array(101).fill(valid.comments[0]) }).success,
    ).toBe(false);
  });
});
