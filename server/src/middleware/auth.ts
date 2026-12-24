
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env, isProd } from "../config/env";
import { unauthorized, forbidden } from "../utils/errors";

export interface AuthUser { id: string; githubLogin: string; role: "user" | "demo"; isDemo: boolean; }
declare global { namespace Express { interface Request { user?: AuthUser; } } }

const OBJECT_ID = /^[a-f\d]{24}$/i;

/** Secure whenever the cookie could travel cross-site or in production. */
export const cookieSecure = isProd || env.COOKIE_SAMESITE === "none";

export function signSession(user: AuthUser): string {
  // Whitelist claims explicitly: the encrypted GitHub token (or anything else
  // on a user record) must never end up inside the JWT.
  const claims: AuthUser = { id: user.id, githubLogin: user.githubLogin, role: user.role, isDemo: user.isDemo };
  return jwt.sign(claims, env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d" });
}
/**
 * Production goes through the same-origin Vercel proxy (client/vercel.json
 * rewrites /api/* to Render, OAuth callback included), so the session cookie
 * is first-party on vercel.app and SameSite=Lax is correct. Partitioned
 * (CHIPS) is only kept for the legacy direct cross-site mode
 * (COOKIE_SAMESITE=none), where Chrome otherwise drops the cookie.
 */
const cookiePartitioned = env.COOKIE_SAMESITE === "none";

export function setSessionCookie(res: Response, user: AuthUser): void {
  res.cookie("session", signSession(user), {
    httpOnly: true, sameSite: env.COOKIE_SAMESITE, secure: cookieSecure,
    partitioned: cookiePartitioned, maxAge: 7 * 864e5, path: "/",
  });
}
export function clearSessionCookie(res: Response): void {
  // Attributes must match the set cookie or some browsers won't clear it.
  res.clearCookie("session", { path: "/", httpOnly: true, sameSite: env.COOKIE_SAMESITE,
    secure: cookieSecure, partitioned: cookiePartitioned });
}

/** Verify + strictly shape-check the session claims; null when invalid. */
export function verifySession(token: string | undefined): AuthUser | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    const { id, githubLogin, role, isDemo } = payload as Record<string, unknown>;
    if (typeof id !== "string" || (id !== "demo" && !OBJECT_ID.test(id))) return null;
    if (typeof githubLogin !== "string" || githubLogin.length === 0 || githubLogin.length > 100) return null;
    if (role !== "user" && role !== "demo") return null;
    if (typeof isDemo !== "boolean" || isDemo !== (role === "demo")) return null;
    return { id, githubLogin, role, isDemo };
  } catch { return null; }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = (req.cookies as Record<string, string> | undefined)?.["session"];
  if (!token) return next(unauthorized());
  const user = verifySession(token);
  if (!user) return next(unauthorized("Invalid or expired session"));
  req.user = user;
  next();
}
export function requireWriteAccess(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  if (req.user.isDemo || req.user.role === "demo") return next(forbidden("Demo workspace is read-only"));
  next();
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const DEMO_MUTATION_EXEMPT = new Set(["/auth/demo", "/auth/logout"]);

/**
 * Backend demo guard for EVERY mutating route (mounted before the router's
 * routes), so a future route that forgets requireWriteAccess still 403s for
 * demo sessions. Unauthenticated requests pass through to the route's own
 * requireAuth (401). Only demo-login and logout are exempt.
 */
export function blockDemoMutations(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATING.has(req.method) || DEMO_MUTATION_EXEMPT.has(req.path)) return next();
  const user = verifySession((req.cookies as Record<string, string> | undefined)?.["session"]);
  if (user?.isDemo) return next(forbidden("Demo workspace is read-only"));
  next();
}
