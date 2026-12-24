
const SECRET_KEY = /(token|secret|password|cookie|signature|authorization|api[-_]?key|ciphertext|authtag|encrypted|private[-_]?key|session)/i;
const SECRET_VALUE = /(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+\S+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g;

/** Strip credential-shaped substrings out of free text (errors, URLs, bodies). */
export function redactString(text: string): string {
  return text.replace(SECRET_VALUE, "[REDACTED]");
}
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) =>
      [k, SECRET_KEY.test(k) ? "[REDACTED]" : redact(v)]));
  }
  if (typeof value === "string") return redactString(value);
  return value;
}
function log(level: string, msg: string, meta?: unknown): void {
  const line = { level, time: new Date().toISOString(), msg: redactString(msg),
    ...(meta !== undefined ? { meta: redact(meta) } : {}) };
  (level === "error" ? console.error : console.log)(JSON.stringify(line));
}
export const logger = {
  info: (m: string, meta?: unknown) => log("info", m, meta),
  warn: (m: string, meta?: unknown) => log("warn", m, meta),
  error: (m: string, meta?: unknown) => log("error", m, meta),
};
