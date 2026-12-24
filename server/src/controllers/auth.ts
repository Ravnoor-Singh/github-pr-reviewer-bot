
import { Request, Response } from "express";
import crypto from "crypto";
import { env } from "../config/env";
import { User } from "../models/User";
import { encryptToken } from "../utils/crypto";
import { getCurrentUser } from "../services/github";
import { setSessionCookie } from "../middleware/auth";
import { ApiError, unauthorized } from "../utils/errors";
import { isDbConnected } from "../config/db";

export function githubLogin(req: Request, res: Response): void {
  if (!env.GITHUB_CLIENT_ID) throw new ApiError(503, "NOT_CONFIGURED", "GITHUB_CLIENT_ID is not configured on the server");
  const state = crypto.randomBytes(24).toString("hex");
  res.cookie("oauth_state", state, { httpOnly: true, sameSite: "lax", maxAge: 10 * 60 * 1000, path: "/" });
  const params = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: env.GITHUB_CALLBACK_URL, scope: "repo read:user user:email", state });
  res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

export async function githubCallback(req: Request, res: Response): Promise<void> {
  const { code, state } = req.query as { code?: string; state?: string };
  const expected = (req.cookies as Record<string, string> | undefined)?.["oauth_state"];
  res.clearCookie("oauth_state", { path: "/" });
  if (!code || !state || !expected || state !== expected) throw unauthorized("Invalid OAuth state");
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) throw new ApiError(503, "NOT_CONFIGURED", "GitHub OAuth is not configured");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let tokenData: { access_token?: string; scope?: string; error?: string };
  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET,
        code, redirect_uri: env.GITHUB_CALLBACK_URL }) });
    tokenData = (await tokenRes.json()) as typeof tokenData;
  } finally { clearTimeout(timer); }
  if (!tokenData.access_token) throw unauthorized(`GitHub OAuth failed: ${tokenData.error ?? "no token"}`);
  const ghUser = await getCurrentUser(tokenData.access_token);
  const user = await User.findOneAndUpdate({ githubId: ghUser.id }, { $set: {
    githubLogin: ghUser.login, displayName: ghUser.name, email: ghUser.email,
    avatarUrl: ghUser.avatar_url, githubAccessToken: encryptToken(tokenData.access_token),
    githubScopes: (tokenData.scope ?? "").split(",").filter(Boolean),
    role: "user", isDemo: false, lastLoginAt: new Date() } }, { upsert: true, new: true });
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
  const user = await User.findById(req.user.id).lean();
  if (!user) throw unauthorized("User no longer exists");
  res.json({ data: { id: String(user._id), githubLogin: user.githubLogin, displayName: user.displayName,
    email: user.email, avatarUrl: user.avatarUrl, role: user.role, isDemo: user.isDemo } });
}

export function logout(_req: Request, res: Response): void {
  res.clearCookie("session", { path: "/", httpOnly: true, sameSite: env.COOKIE_SAMESITE });
  res.json({ data: { ok: true } });
}

export async function demoLogin(_req: Request, res: Response): Promise<void> {
  let id = "demo";
  if (isDbConnected()) {
    const demoUser = await User.findOne({ isDemo: true }).lean();
    if (demoUser) id = String(demoUser._id);
  }
  setSessionCookie(res, { id, githubLogin: "demo", role: "demo", isDemo: true });
  res.json({ data: { id, githubLogin: "demo", displayName: "Demo Guest", avatarUrl: null, role: "demo", isDemo: true } });
}
