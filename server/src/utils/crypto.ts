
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
  if (!signature || !signature.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex"));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
