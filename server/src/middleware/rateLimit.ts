
import rateLimit from "express-rate-limit";
import { Request } from "express";

const base = { standardHeaders: true, legacyHeaders: false } as const;

/** IPv6-safe IP key: bucket IPv6 clients by /64 so rotating addresses can't evade limits. */
function ipKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const bare = ip.replace(/^::ffff:/i, "");
  if (!bare.includes(":")) return bare;
  return bare.split(":").slice(0, 4).join(":") + "::/64";
}

/** Global ceiling for every route. */
export const globalLimiter = rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 600 });

/**
 * Auth endpoints (OAuth start/callback, demo login, logout): strict, but
 * successful responses don't count so legitimate sign-ins aren't throttled.
 */
export const authLimiter = rateLimit({
  ...base, windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true,
});

/** Manual rerun triggers an LLM review — expensive, so per-user and tight. */
export const rerunLimiter = rateLimit({
  ...base, windowMs: 60 * 60 * 1000, limit: 20,
  keyGenerator: (req: Request) => req.user?.id ?? ipKey(req.ip),
});

/** GitHub webhook deliveries: bursty but bounded; signature check still applies. */
export const webhookLimiter = rateLimit({ ...base, windowMs: 5 * 60 * 1000, limit: 300 });
