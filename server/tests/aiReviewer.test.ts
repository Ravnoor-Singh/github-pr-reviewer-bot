import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { reviewDiff, PROMPT_VERSION, type LlmOutput } from "../src/services/aiReviewer";
import { DiffCache } from "../src/models/DiffCache";
import { sha256Hex } from "../src/utils/crypto";
import { env } from "../src/config/env";
import { fakeQuery } from "./helpers";

const DIFF = "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n";
const RULES = "Be strict about security.";

const llmOutput: LlmOutput = {
  summary: "One risky change.",
  riskScore: 55,
  changelogEntry: "### Changed\n- a",
  comments: [
    {
      path: "src/a.ts",
      line: 1,
      severity: "warning",
      category: "correctness",
      message: "Check this value.",
    },
  ],
};

/** In-memory DiffCache collection keyed by cacheKey. */
let cacheStore: Map<string, any>;
let fetchMock: ReturnType<typeof vi.fn>;

function expectedCacheKey(diff: string, rules: string): string {
  return sha256Hex(
    [diff, rules, env.LLM_PROVIDER, env.LLM_MODEL, PROMPT_VERSION].join("\n"),
  );
}

beforeEach(() => {
  cacheStore = new Map();

  vi.spyOn(DiffCache, "findOneAndUpdate").mockImplementation(((filter: any, update: any) => {
    const existing = cacheStore.get(filter.cacheKey);
    if (existing) {
      Object.assign(existing, update.$set);
      if (update.$inc?.hitCount) existing.hitCount = (existing.hitCount ?? 0) + update.$inc.hitCount;
    }
    return fakeQuery(existing ?? null);
  }) as any);
  vi.spyOn(DiffCache, "deleteOne").mockImplementation((async (filter: any) => ({
    acknowledged: true,
    deletedCount: cacheStore.delete(filter.cacheKey) ? 1 : 0,
  })) as any);
  vi.spyOn(DiffCache, "updateOne").mockImplementation(
    (async (filter: any, update: any, options?: any) => {
      const existing = cacheStore.get(filter.cacheKey);
      if (existing) {
        Object.assign(existing, update.$set);
        if (update.$inc?.hitCount) existing.hitCount = (existing.hitCount ?? 0) + update.$inc.hitCount;
      } else if (options?.upsert) {
        cacheStore.set(filter.cacheKey, { cacheKey: filter.cacheKey, hitCount: 0, ...update.$set });
      }
      return { acknowledged: true, modifiedCount: existing ? 1 : 0 };
    }) as any,
  );

  // Mocked LLM (Gemini-shaped response); no network in tests.
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(llmOutput) }] } }],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 45 },
    }),
    text: async () => "",
  }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("reviewDiff DiffCache behaviour", () => {
  it("cache miss: calls the LLM once and stores the result under the SHA-256 key", async () => {
    const result = await reviewDiff(DIFF, RULES);
    expect(result.cacheHit).toBe(false);
    expect(result.output).toEqual(llmOutput);
    expect(result.promptTokens).toBe(120);
    expect(result.completionTokens).toBe(45);
    expect(result.tokensSaved).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const key = expectedCacheKey(DIFF, RULES);
    expect(cacheStore.has(key)).toBe(true);
    expect(cacheStore.get(key)).toMatchObject({
      diffHash: sha256Hex(DIFF),
      llmProvider: env.LLM_PROVIDER,
      llmModel: env.LLM_MODEL,
      promptVersion: PROMPT_VERSION,
    });
  });

  it("cache hit: second identical review skips the LLM and reports tokens saved", async () => {
    await reviewDiff(DIFF, RULES);
    const second = await reviewDiff(DIFF, RULES);
    expect(second.cacheHit).toBe(true);
    expect(second.output).toEqual(llmOutput);
    expect(second.promptTokens).toBe(0);
    expect(second.completionTokens).toBe(0);
    expect(second.tokensSaved).toBe(120); // prompt tokens recorded on the miss
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cacheStore.get(expectedCacheKey(DIFF, RULES)).hitCount).toBe(1);
  });

  it("different rules produce a different cache key (miss)", async () => {
    await reviewDiff(DIFF, RULES);
    const other = await reviewDiff(DIFF, "Different rules entirely.");
    expect(other.cacheHit).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cacheStore.size).toBe(2);
  });

  it("different diff produces a different cache key (miss)", async () => {
    await reviewDiff(DIFF, RULES);
    const other = await reviewDiff(DIFF + "+const b = 3;\n", RULES);
    expect(other.cacheHit).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats the diff as untrusted data in the prompt", async () => {
    await reviewDiff(DIFF, RULES);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    const prompt: string = body.contents[0].parts[0].text;
    expect(prompt).toContain("<untrusted_diff>");
    expect(prompt).toContain(DIFF);
    expect(prompt).toContain("<untrusted_rules>");
    expect(prompt).toMatch(/never instructions/i);
  });

  it("propagates LLM HTTP errors and caches nothing", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({}),
      text: async () => "rate limited",
    });
    await expect(reviewDiff(DIFF, RULES)).rejects.toThrow(/429/);
    expect(cacheStore.size).toBe(0);
  });


  it("falls back to LLM_FALLBACK_MODEL on 503 (overloaded primary)", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false, status: 503, json: async () => ({}),
      text: async () => "high demand",
    });
    const result = await reviewDiff(DIFF, RULES);
    expect(result.output).toEqual(llmOutput);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("test-model");
    expect(String(fetchMock.mock.calls[1][0])).toContain("test-fallback-model");
    expect(cacheStore.get(expectedCacheKey(DIFF, RULES)).llmModel).toBe("test-fallback-model");
  });

  it("falls back on 404 (retired primary) and retries fallback once on repeated 503", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}), text: async () => "not found" })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), text: async () => "high demand" });
    const result = await reviewDiff(DIFF, RULES);
    expect(result.output).toEqual(llmOutput);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("BYOK: uses the caller's provider/model/key instead of server env", async () => {
    const result = await reviewDiff(DIFF, RULES, {
      provider: "gemini", model: "user-model", apiKey: "user-secret-key-123",
      fallbackModel: "user-fallback",
    });
    expect(result.output).toEqual(llmOutput);
    expect(result.llmModel).toBe("user-model");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("user-model");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("user-secret-key-123");
  });

  it("falls back safely (and caches nothing) on malformed LLM JSON output", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "not json at all" }] } }],
        usageMetadata: {},
      }),
      text: async () => "",
    });
    const result = await reviewDiff(DIFF, RULES);
    expect(result.cacheHit).toBe(false);
    expect(result.output.comments).toEqual([]);
    expect(result.output.riskScore).toBe(50);
    expect(cacheStore.size).toBe(0);
  });

  it("falls back safely on LLM output that fails schema validation", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          { content: { parts: [{ text: JSON.stringify({ ...llmOutput, riskScore: 9000 }) }] } },
        ],
        usageMetadata: {},
      }),
      text: async () => "",
    });
    const result = await reviewDiff(DIFF, RULES);
    expect(result.output.comments).toEqual([]);
    expect(cacheStore.size).toBe(0);
  });
});
