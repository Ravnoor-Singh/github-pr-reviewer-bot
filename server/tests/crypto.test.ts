import { describe, it, expect } from "vitest";
import crypto from "crypto";
import {
  encryptToken,
  decryptToken,
  sha256Hex,
  verifyWebhookSignature,
} from "../src/utils/crypto";

describe("AES-256-GCM token encryption", () => {
  it("round-trips a GitHub token", () => {
    const envelope = encryptToken("gho_exampletoken1234567890");
    expect(envelope.ciphertext).not.toContain("gho_");
    expect(envelope.keyVersion).toBe(1);
    expect(decryptToken(envelope)).toBe("gho_exampletoken1234567890");
  });

  it.each(["", "a", "unicode ✓ token 🔐", "x".repeat(5000)])(
    "round-trips %j",
    (plaintext) => {
      expect(decryptToken(encryptToken(plaintext))).toBe(plaintext);
    },
  );

  it("uses a fresh IV per encryption (ciphertexts differ)", () => {
    const a = encryptToken("same-plaintext");
    const b = encryptToken("same-plaintext");
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(decryptToken(a)).toBe(decryptToken(b));
  });

  it("rejects a tampered ciphertext", () => {
    const envelope = encryptToken("secret-token");
    const tampered = {
      ...envelope,
      ciphertext: Buffer.from("tampered-bytes!!").toString("base64"),
    };
    expect(() => decryptToken(tampered)).toThrow();
  });

  it("rejects a tampered auth tag", () => {
    const envelope = encryptToken("secret-token");
    const tag = Buffer.from(envelope.authTag, "base64");
    tag[0] = tag[0]! ^ 0xff;
    expect(() => decryptToken({ ...envelope, authTag: tag.toString("base64") })).toThrow();
  });
});

describe("sha256Hex (diff-cache key material)", () => {
  it("matches the known SHA-256 vector for 'abc'", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("is deterministic and 64 hex chars", () => {
    const key = sha256Hex("diff\nrules\ngemini\ntest-model\nv1");
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256Hex("diff\nrules\ngemini\ntest-model\nv1")).toBe(key);
  });

  it("changes when any cache-key component changes", () => {
    const base = sha256Hex("diff\nrules\ngemini\nmodel-a\nv1");
    expect(sha256Hex("diff2\nrules\ngemini\nmodel-a\nv1")).not.toBe(base);
    expect(sha256Hex("diff\nrules2\ngemini\nmodel-a\nv1")).not.toBe(base);
    expect(sha256Hex("diff\nrules\nanthropic\nmodel-a\nv1")).not.toBe(base);
    expect(sha256Hex("diff\nrules\ngemini\nmodel-b\nv1")).not.toBe(base);
    expect(sha256Hex("diff\nrules\ngemini\nmodel-a\nv2")).not.toBe(base);
  });

  it("hashes strings and buffers identically", () => {
    expect(sha256Hex(Buffer.from("payload"))).toBe(sha256Hex("payload"));
  });
});

describe("verifyWebhookSignature", () => {
  const body = Buffer.from(JSON.stringify({ action: "opened" }));
  const secret = "test-only-webhook-secret";
  const sign = (data: Buffer, key: string) =>
    "sha256=" + crypto.createHmac("sha256", key).update(data).digest("hex");

  it("accepts a valid signature", () => {
    expect(verifyWebhookSignature(body, sign(body, secret), secret)).toBe(true);
  });

  it("rejects a signature made with the wrong secret", () => {
    expect(verifyWebhookSignature(body, sign(body, "other-secret"), secret)).toBe(false);
  });

  it("rejects a tampered body", () => {
    expect(verifyWebhookSignature(Buffer.from("{}"), sign(body, secret), secret)).toBe(false);
  });

  it("rejects a missing signature", () => {
    expect(verifyWebhookSignature(body, undefined, secret)).toBe(false);
    expect(verifyWebhookSignature(body, "", secret)).toBe(false);
  });

  it("rejects malformed signatures without throwing", () => {
    expect(verifyWebhookSignature(body, "sha1=abc", secret)).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=short", secret)).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=" + "z".repeat(64), secret)).toBe(false);
  });
});
