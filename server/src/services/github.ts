
import { logger, redactString } from "../utils/logger";

const API = "https://api.github.com";
export interface GhRepo { id: number; name: string; full_name: string; private: boolean;
  default_branch: string; html_url: string; owner: { login: string }; }
export interface GhPr { number: number; title: string; html_url: string; state: string; draft: boolean;
  user: { login: string };
  base: { ref: string; sha: string; repo?: { full_name: string } | null };
  head: { ref: string; sha: string; repo?: { full_name: string } | null };
  additions: number; deletions: number; changed_files: number; }
export interface GhUser { id: number; login: string; name: string | null; email: string | null; avatar_url: string; }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const seg = (v: string): string => encodeURIComponent(v);

function assertPrNumber(n: number): void {
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid PR number");
}
function assertSha(sha: string): void {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error("Invalid commit SHA");
}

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
      // Redact before the body can reach logs/DB: provider errors can echo
      // submitted config (e.g. webhook settings).
      const detail = redactString((await res.text()).slice(0, 300));
      throw new Error(`GitHub API ${res.status} on ${path.split("?")[0]}: ${detail}`);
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

/** Paginated (max 5 pages / 500 repos) so large accounts aren't truncated at 100. */
export async function listUserRepos(token: string): Promise<GhRepo[]> {
  const repos: GhRepo[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await githubFetch<GhRepo[]>(token,
      `/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  return repos;
}
export const getCurrentUser = (token: string) => githubFetch<GhUser>(token, "/user");
export function getPr(token: string, owner: string, repo: string, n: number): Promise<GhPr> {
  assertPrNumber(n);
  return githubFetch<GhPr>(token, `/repos/${seg(owner)}/${seg(repo)}/pulls/${n}`);
}
/** Current head SHA of a branch (push reviews commit straight to it). */
export async function getBranchHead(token: string, owner: string, repo: string, branch: string): Promise<string> {
  const data = await githubFetch<{ object?: { sha?: string } }>(
    token, `/repos/${seg(owner)}/${seg(repo)}/git/ref/heads/${branch.split("/").map(seg).join("/")}`);
  if (!data.object?.sha) throw new Error(`GitHub did not return head for branch ${branch}`);
  return data.object.sha;
}
export function getPrDiff(token: string, owner: string, repo: string, n: number): Promise<string> {
  assertPrNumber(n);
  return githubFetch<string>(token, `/repos/${seg(owner)}/${seg(repo)}/pulls/${n}`, {}, "application/vnd.github.diff");
}
export function getCommitDiff(token: string, owner: string, repo: string, sha: string): Promise<string> {
  assertSha(sha);
  return githubFetch<string>(token, `/repos/${seg(owner)}/${seg(repo)}/commits/${seg(sha)}`, {}, "application/vnd.github.diff");
}

export async function getReviewRules(token: string, owner: string, repo: string, ref: string): Promise<string | null> {
  try {
    const data = await githubFetch<{ content?: string; encoding?: string }>(
      token, `/repos/${seg(owner)}/${seg(repo)}/contents/.reviewrules?ref=${encodeURIComponent(ref)}`);
    if (!data.content || data.encoding !== "base64") return null;
    // Only the first 8k chars are ever used; don't decode a huge file whole.
    return Buffer.from(data.content.slice(0, 16384), "base64").toString("utf8").slice(0, 8000);
  } catch { return null; }
}

export async function createWebhook(token: string, owner: string, repo: string, url: string, secret: string): Promise<number> {
  try {
    const hook = await githubFetch<{ id: number }>(token, `/repos/${seg(owner)}/${seg(repo)}/hooks`, {
      method: "POST", body: JSON.stringify({ name: "web", active: true, events: ["pull_request", "push"],
        config: { url, content_type: "json", secret, insecure_ssl: "0" } }) });
    return hook.id;
  } catch (err) {
    // 422 usually means our hook already exists (reconnect) — reuse it
    // instead of reporting the webhook as broken.
    if (!(err instanceof Error) || !err.message.includes("GitHub API 422")) throw err;
    const hooks = await githubFetch<{ id: number; config?: { url?: string } }[]>(
      token, `/repos/${seg(owner)}/${seg(repo)}/hooks?per_page=100`);
    const existing = hooks.find((h) => h.config?.url === url);
    if (!existing) throw err;
    return existing.id;
  }
}
export async function deleteWebhook(token: string, owner: string, repo: string, hookId: number): Promise<void> {
  if (!Number.isInteger(hookId) || hookId <= 0) throw new Error("Invalid webhook id");
  await githubFetch<unknown>(token, `/repos/${seg(owner)}/${seg(repo)}/hooks/${hookId}`, { method: "DELETE" });
}

export interface InlineComment { path: string; line: number; side: "RIGHT"; body: string; }

const GITHUB_BODY_LIMIT = 60000; // GitHub rejects comment bodies over 65536 chars

/** Neutralize @mentions in model-generated text so reviews can't ping people. */
export function sanitizeGithubMarkdown(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9])/g, "@\u200b");
}

export async function postPrReview(token: string, owner: string, repo: string, n: number,
  commitId: string, summary: string, comments: InlineComment[]): Promise<number> {
  assertPrNumber(n); assertSha(commitId);
  const safeSummary = sanitizeGithubMarkdown(summary).slice(0, GITHUB_BODY_LIMIT);
  const safeComments = comments.slice(0, 50).map((c) => ({
    path: c.path, line: c.line, side: c.side,
    body: sanitizeGithubMarkdown(c.body).slice(0, 10000),
  }));
  try {
    const review = await githubFetch<{ id: number }>(token, `/repos/${seg(owner)}/${seg(repo)}/pulls/${n}/reviews`, {
      method: "POST", body: JSON.stringify({ commit_id: commitId, body: safeSummary, event: "COMMENT", comments: safeComments }) });
    return review.id;
  } catch (err) {
    // Only a 422 (inline position/commit rejected) falls back to a summary
    // issue comment; auth/rate-limit/server errors must surface, not be
    // masked by a second doomed request.
    if (!(err instanceof Error) || !err.message.includes("GitHub API 422")) throw err;
    logger.warn("Inline review rejected (422), falling back to summary comment", { message: err.message });
    const fallback = (safeSummary + "\n\n" +
      safeComments.map((c) => `- **${c.path}:${c.line}** ${c.body}`).join("\n")).slice(0, GITHUB_BODY_LIMIT);
    const issue = await githubFetch<{ id: number }>(token, `/repos/${seg(owner)}/${seg(repo)}/issues/${n}/comments`, {
      method: "POST", body: JSON.stringify({ body: fallback }) });
    return issue.id;
  }
}

export interface GhFileContent { content: string; sha: string; size: number; }

/** Encode a repo-relative path segment-by-segment (slashes stay separators). */
const encodePath = (path: string): string => path.split("/").map(seg).join("/");

/**
 * Read one file at an exact ref via the Contents API. Returns the blob SHA
 * too, so a later write can prove the file did not change in between.
 */
export async function getFileContent(token: string, owner: string, repo: string,
  path: string, ref: string): Promise<GhFileContent> {
  const data = await githubFetch<{ type?: string; encoding?: string; content?: string;
    sha?: string; size?: number }>(
    token, `/repos/${seg(owner)}/${seg(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
  if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string" || !data.sha) {
    throw new Error(`GitHub did not return file content for ${path}`);
  }
  return { content: Buffer.from(data.content, "base64").toString("utf8"),
    sha: data.sha, size: data.size ?? 0 };
}

/**
 * Commit a full-file replacement to a branch via the Contents API. `sha` is
 * the blob SHA the replacement was based on — GitHub rejects the write if
 * the file changed since, which is the last line of stale-write defense.
 */
export async function updateFileContent(token: string, owner: string, repo: string,
  path: string, input: { message: string; content: string; sha: string; branch: string }):
  Promise<{ commitSha: string; commitUrl: string }> {
  const data = await githubFetch<{ commit?: { sha?: string; html_url?: string } }>(
    token, `/repos/${seg(owner)}/${seg(repo)}/contents/${encodePath(path)}`, {
      method: "PUT",
      body: JSON.stringify({ message: input.message,
        content: Buffer.from(input.content, "utf8").toString("base64"),
        sha: input.sha, branch: input.branch }),
    });
  if (!data.commit?.sha) throw new Error("GitHub did not return a commit for the auto-fix");
  return { commitSha: data.commit.sha,
    commitUrl: data.commit.html_url ?? `https://github.com/${owner}/${repo}/commit/${data.commit.sha}` };
}
