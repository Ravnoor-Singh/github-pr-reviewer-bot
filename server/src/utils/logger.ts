
const SECRET_KEY = /(token|secret|password|cookie|signature|authorization|api[-_]?key)/i;
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) =>
      [k, SECRET_KEY.test(k) ? "[REDACTED]" : redact(v)]));
  }
  if (typeof value === "string" && /(ghp_|gho_|github_pat_|sk-|Bearer\s)/.test(value)) return "[REDACTED]";
  return value;
}
function log(level: string, msg: string, meta?: unknown): void {
  const line = { level, time: new Date().toISOString(), msg, ...(meta !== undefined ? { meta: redact(meta) } : {}) };
  (level === "error" ? console.error : console.log)(JSON.stringify(line));
}
export const logger = {
  info: (m: string, meta?: unknown) => log("info", m, meta),
  warn: (m: string, meta?: unknown) => log("warn", m, meta),
  error: (m: string, meta?: unknown) => log("error", m, meta),
};
