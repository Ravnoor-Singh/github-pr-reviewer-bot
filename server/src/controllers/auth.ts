
import { Request, Response } from "express";
import crypto from "crypto";
import { env } from "../config/env";
import { User } from "../models/User";
import { encryptToken, timingSafeStringEqual } from "../utils/crypto";
import { getCurrentUser } from "../services/github";
import { setSessionCookie, clearSessionCookie, cookieSecure } from "../middleware/auth";
import { ApiError, unauthorized } from "../utils/errors";
import { isDbConnected } from "../config/db";
import { logger } from "../utils/logger";

function requireOAuthConfig(): void {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY) {
    throw new ApiError(503, "NOT_CONFIGURED",
      "GitHub OAuth is not fully configured on the server (client id/secret and TOKEN_ENCRYPTION_KEY are required)");
  }
}

export function githubLogin(_req: Request, res: Response): void {
  requireOAuthConfig();
  const state = crypto.randomBytes(32).toString("hex");
  // SameSite=lax (not strict) so the cookie survives GitHub's top-level
  // redirect back to the callback; HttpOnly + Secure + short-lived + single-use.
  res.cookie("oauth_state", state, { httpOnly: true, sameSite: "lax", secure: cookieSecure,
    maxAge: 10 * 60 * 1000, path: "/" });
  const params = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID!,
    redirect_uri: env.GITHUB_CALLBACK_URL, scope: "repo read:user user:email", state });
  res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

export async function githubCallback(req: Request, res: Response): Promise<void> {
  const code = typeof req.query["code"] === "string" ? req.query["code"] : undefined;
  const state = typeof req.query["state"] === "string" ? req.query["state"] : undefined;
  const expected = (req.cookies as Record<string, string> | undefined)?.["oauth_state"];
  res.clearCookie("oauth_state", { path: "/", httpOnly: true, sameSite: "lax", secure: cookieSecure });
  if (!code || code.length > 512 || !state || !expected || !timingSafeStringEqual(state, expected)) {
    throw unauthorized("Invalid OAuth state");
  }
  requireOAuthConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let tokenData: { access_token?: string; scope?: string; error?: string };
  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET,
        code, redirect_uri: env.GITHUB_CALLBACK_URL }) });
    tokenData = (await tokenRes.json().catch(() => ({}))) as typeof tokenData;
  } finally { clearTimeout(timer); }
  if (!tokenData.access_token) {
    // Generic message: don't echo provider error detail to the client.
    logger.warn("GitHub OAuth token exchange failed", { providerError: tokenData.error ?? "no_token" });
    throw unauthorized("GitHub OAuth failed");
  }
  const ghUser = await getCurrentUser(tokenData.access_token);
  const user = await User.findOneAndUpdate({ githubId: ghUser.id }, { $set: {
    githubLogin: ghUser.login, displayName: ghUser.name, email: ghUser.email,
    avatarUrl: ghUser.avatar_url, githubAccessToken: encryptToken(tokenData.access_token),
    githubScopes: (tokenData.scope ?? "").split(",").filter(Boolean),
    role: "user", isDemo: false, lastLoginAt: new Date() } }, { upsert: true, new: true });
  // Only id/login/role go into the session — never the GitHub token.
  setSessionCookie(res, { id: String(user._id), githubLogin: user.githubLogin, role: "user", isDemo: false });
  res.redirect(`${env.CLIENT_URL}/app`);
}

export async function me(req: Request, res: Response): Promise<void> {
  if (!req.user) throw unauthorized();
  if (req.user.isDemo) {
    res.json({ data: { id: req.user.id, githubLogin: "demo", displayName: "Demo Guest",
      avatarUrl: null, role: "demo", isDemo: true } });
    return;
  }
  // githubAccessToken is select:false on the schema; whitelist fields anyway.
  const user = await User.findById(req.user.id)
    .select("githubLogin displayName email avatarUrl role isDemo").lean();
  if (!user) throw unauthorized("User no longer exists");
  res.json({ data: { id: String(user._id), githubLogin: user.githubLogin, displayName: user.displayName,
    email: user.email, avatarUrl: user.avatarUrl, role: user.role, isDemo: user.isDemo } });
}

export function logout(_req: Request, res: Response): void {
  clearSessionCookie(res);
  res.json({ data: { ok: true } });
}

export async function demoLogin(_req: Request, res: Response): Promise<void> {
  let id = "demo";
  if (isDbConnected()) {
    const demoUser = await User.findOne({ isDemo: true }).select("_id").lean();
    if (demoUser) id = String(demoUser._id);
  }
  setSessionCookie(res, { id, githubLogin: "demo", role: "demo", isDemo: true });
  res.json({ data: { id, githubLogin: "demo", displayName: "Demo Guest", avatarUrl: null, role: "demo", isDemo: true } });
}
