import { describe, it, expect, beforeAll } from "vitest";
import crypto from "crypto";

process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");

describe("diffParser", async () => {
  const { parseUnifiedDiff, filterAndChunk, isIgnoredPath } = await import("../src/services/diffParser");
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@", " const x = 1;", "-const y = 2;", "+const y = 3;", "+const z = 4;", " export {};",
    "diff --git a/package-lock.json b/package-lock.json", "--- a/package-lock.json", "+++ b/package-lock.json",
    "@@ -1 +1 @@", "-{}", "+{}",
  ].join("\n");
  it("parses hunks with exact new-side line numbers", () => {
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(2);
    const adds = files[0]!.hunks[0]!.lines.filter((l) => l.type === "add");
    expect(adds.map((l) => l.newLine)).toEqual([2, 3]);
    expect(files[0]!.additions).toBe(2);
  });
  it("filters lockfiles", () => {
    expect(isIgnoredPath("package-lock.json")).toBe(true);
    const { files, skipped } = filterAndChunk(parseUnifiedDiff(diff));
    expect(files).toHaveLength(1);
    expect(skipped).toHaveLength(1);
  });
});

describe("crypto", async () => {
  const { encryptToken, decryptToken, verifyWebhookSignature } = await import("../src/utils/crypto");
  it("AES-256-GCM round-trips", () => {
    const envlp = encryptToken("gho_secret_token");
    expect(envlp.ciphertext).not.toContain("gho_");
    expect(decryptToken(envlp)).toBe("gho_secret_token");
  });
  it("verifies webhook HMAC and rejects tampering", () => {
    const body = Buffer.from('{"action":"opened"}');
    const sig = "sha256=" + crypto.createHmac("sha256", "s3cret").update(body).digest("hex");
    expect(verifyWebhookSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyWebhookSignature(Buffer.from("{}"), sig, "s3cret")).toBe(false);
    expect(verifyWebhookSignature(body, undefined, "s3cret")).toBe(false);
  });
});
