
import crypto from "crypto";
import { env } from "../config/env";

export interface TokenEnvelope { ciphertext: string; iv: string; authTag: string; keyVersion: number; }

function key(): Buffer {
  if (!env.TOKEN_ENCRYPTION_KEY) throw new Error("TOKEN_ENCRYPTION_KEY is not configured");
  const raw = Buffer.from(env.TOKEN_ENCRYPTION_KEY, "base64");
  if (raw.length === 32) return raw;
  // Accept a 64-char hex key too.
  const hex = Buffer.from(env.TOKEN_ENCRYPTION_KEY, "hex");
  if (hex.length === 32) return hex;
  throw new Error("TOKEN_ENCRYPTION_KEY must decode to 32 bytes (base64 or hex)");
}
export function encryptToken(plaintext: string): TokenEnvelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"), keyVersion: 1 };
}
export function decryptToken(envlp: TokenEnvelope): string {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(envlp.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envlp.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(envlp.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}
export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!Buffer.isBuffer(rawBody) || !signature) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signature.trim());
  if (!match?.[1]) return false;
  // Compare the decoded digest bytes in constant time.
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(match[1], "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(expected, actual);
}

/** Constant-time string equality (OAuth state, etc.). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
