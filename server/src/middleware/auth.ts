
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env, isProd } from "../config/env";
import { unauthorized, forbidden } from "../utils/errors";

export interface AuthUser { id: string; githubLogin: string; role: "user" | "demo"; isDemo: boolean; }
declare global { namespace Express { interface Request { user?: AuthUser; } } }

export function signSession(user: AuthUser): string {
  return jwt.sign(user, env.JWT_SECRET, { expiresIn: "7d" });
}
export function setSessionCookie(res: Response, user: AuthUser): void {
  res.cookie("session", signSession(user), {
    httpOnly: true, sameSite: env.COOKIE_SAMESITE,
    secure: isProd || env.COOKIE_SAMESITE === "none",
    maxAge: 7 * 864e5, path: "/",
  });
}
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = (req.cookies as Record<string, string> | undefined)?.["session"];
  if (!token) return next(unauthorized());
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
    req.user = { id: String(payload["id"]), githubLogin: String(payload["githubLogin"]),
      role: payload["role"] === "demo" ? "demo" : "user", isDemo: payload["isDemo"] === true };
    next();
  } catch { next(unauthorized("Invalid or expired session")); }
}
export function requireWriteAccess(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  if (req.user.isDemo || req.user.role === "demo") return next(forbidden("Demo workspace is read-only"));
  next();
}
