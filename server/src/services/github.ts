
import { logger } from "../utils/logger";

const API = "https://api.github.com";
export interface GhRepo { id: number; name: string; full_name: string; private: boolean;
  default_branch: string; html_url: string; owner: { login: string }; }
export interface GhPr { number: number; title: string; html_url: string; state: string; draft: boolean;
  user: { login: string }; base: { ref: string; sha: string }; head: { ref: string; sha: string };
  additions: number; deletions: number; changed_files: number; }
export interface GhUser { id: number; login: string; name: string | null; email: string | null; avatar_url: string; }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function githubFetch<T>(token: string, path: string, init: RequestInit = {}, accept = "application/vnd.github+json"): Promise<T> {
  let lastError: Error = new Error("GitHub request failed");
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(path.startsWith("http") ? path : API + path, {
        ...init, signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "pr-reviewer-bot",
          ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
      });
      clearTimeout(timer);
      if (res.ok) return (accept.includes("diff") || accept.includes("raw") ? await res.text() : await res.json()) as T;
      const remaining = res.headers.get("x-ratelimit-remaining");
      if ((res.status === 403 || res.status === 429) && remaining === "0") {
        const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
        const wait = Math.min(Math.max(reset - Date.now(), 1000), 60000);
        logger.warn("GitHub rate limited, backing off", { wait });
        await sleep(wait); continue;
      }
      if (res.status >= 500 && attempt < 2) { await sleep(500 * 2 ** attempt); continue; }
      throw new Error(`GitHub API ${res.status} on ${path}: ${(await res.text()).slice(0, 300)}`);
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2 && (lastError.name === "AbortError" || lastError.message.includes("fetch"))) {
        await sleep(500 * 2 ** attempt); continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

export const listUserRepos = (token: string) =>
  githubFetch<GhRepo[]>(token, "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member");
export const getCurrentUser = (token: string) => githubFetch<GhUser>(token, "/user");
export const getPr = (token: string, owner: string, repo: string, n: number) =>
  githubFetch<GhPr>(token, `/repos/${owner}/${repo}/pulls/${n}`);
export const getPrDiff = (token: string, owner: string, repo: string, n: number) =>
  githubFetch<string>(token, `/repos/${owner}/${repo}/pulls/${n}`, {}, "application/vnd.github.diff");
export const getCommitDiff = (token: string, owner: string, repo: string, sha: string) =>
  githubFetch<string>(token, `/repos/${owner}/${repo}/commits/${sha}`, {}, "application/vnd.github.diff");

export async function getReviewRules(token: string, owner: string, repo: string, ref: string): Promise<string | null> {
  try {
    const data = await githubFetch<{ content: string; encoding: string }>(
      token, `/repos/${owner}/${repo}/contents/.reviewrules?ref=${encodeURIComponent(ref)}`);
    return Buffer.from(data.content, "base64").toString("utf8").slice(0, 8000);
  } catch { return null; }
}
export async function createWebhook(token: string, owner: string, repo: string, url: string, secret: string): Promise<number> {
  const hook = await githubFetch<{ id: number }>(token, `/repos/${owner}/${repo}/hooks`, {
    method: "POST", body: JSON.stringify({ name: "web", active: true, events: ["pull_request", "push"],
      config: { url, content_type: "json", secret, insecure_ssl: "0" } }) });
  return hook.id;
}
export async function deleteWebhook(token: string, owner: string, repo: string, hookId: number): Promise<void> {
  await githubFetch<unknown>(token, `/repos/${owner}/${repo}/hooks/${hookId}`, { method: "DELETE" });
}
export interface InlineComment { path: string; line: number; side: "RIGHT"; body: string; }
export async function postPrReview(token: string, owner: string, repo: string, n: number,
  commitId: string, summary: string, comments: InlineComment[]): Promise<number> {
  try {
    const review = await githubFetch<{ id: number }>(token, `/repos/${owner}/${repo}/pulls/${n}/reviews`, {
      method: "POST", body: JSON.stringify({ commit_id: commitId, body: summary, event: "COMMENT", comments }) });
    return review.id;
  } catch (err) {
    // Fallback: line positions rejected — post summary with findings appended.
    logger.warn("Inline review rejected, falling back to summary comment", { message: err instanceof Error ? err.message : "" });
    const fallback = summary + "\n\n" + comments.map((c) => `- **${c.path}:${c.line}** ${c.body}`).join("\n");
    const issue = await githubFetch<{ id: number }>(token, `/repos/${owner}/${repo}/issues/${n}/comments`, {
      method: "POST", body: JSON.stringify({ body: fallback }) });
    return issue.id;
  }
}
