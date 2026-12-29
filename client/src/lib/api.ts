import type { Analytics, FixApplyResult, FixPreview, LlmProvider, LlmSettings, Repo, RepoPatch, RepoRules, RepoStats, Review, ReviewDetail, User } from './types';

/**
 * Production is same-origin: client/vercel.json rewrites /api/* to the Render
 * API, so requests (and the OAuth sign-in/callback navigations) stay on the
 * vercel.app domain and the session cookie is first-party. Cross-site cookies
 * (vercel.app -> onrender.com) get dropped/blocked by Chrome, which bounced
 * sign-in back to the landing page. Any VITE_API_BASE_URL set on Vercel is
 * therefore intentionally ignored in production builds; it only applies to
 * local dev, where there is no proxy.
 */
const rawBase = import.meta.env.PROD
  ? ''
  : (import.meta.env.VITE_API_BASE_URL ??
    import.meta.env.VITE_API_URL?.replace(/\/api(\/v1)?\/?$/, '') ??
    'http://localhost:5000');

export const API_BASE_URL = rawBase.replace(/\/$/, '');
export const GITHUB_SIGN_IN_URL = `${API_BASE_URL}/api/auth/github`;

const DEMO_KEY = 'reviewbot-demo-mode';
export const DEMO_CHANGE_EVENT = 'reviewbot-demo-change';
/** Fired when a data request returns 401: the session expired mid-use. */
export const SESSION_EXPIRED_EVENT = 'reviewbot-session-expired';

/**
 * Reads that can fall back to the bundled demo dataset get a short timeout so
 * an unreachable/hanging API surfaces the demo in seconds instead of leaving
 * skeletons up through long fetch + retry cycles. Writes keep a generous
 * timeout (connecting a repo installs a webhook via the GitHub API).
 */
const DEMO_READ_TIMEOUT_MS = 4_000;
const WRITE_TIMEOUT_MS = 15_000;

/**
 * Demo mode chosen explicitly by the user persists across reloads. Demo mode
 * entered automatically because the API was unreachable is session-only, so a
 * reload after the API recovers (or a GitHub sign-in) is not trapped in demo.
 */
let sessionDemoFallback = false;

export function isBundledDemoMode(): boolean {
  if (sessionDemoFallback) return true;
  try {
    return window.localStorage.getItem(DEMO_KEY) === '1';
  } catch {
    return false;
  }
}

export function setBundledDemoMode(on: boolean, options?: { persist?: boolean }): void {
  sessionDemoFallback = on && options?.persist === false;
  try {
    if (on && options?.persist !== false) window.localStorage.setItem(DEMO_KEY, '1');
    else if (!on) window.localStorage.removeItem(DEMO_KEY);
  } catch {
    // Storage may be unavailable (private mode); demo still works for the session via query cache.
  }
  window.dispatchEvent(new CustomEvent(DEMO_CHANGE_EVENT));
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Accepts both the `{ data: ... }` envelope and bare payloads. */
function unwrap<T>(payload: unknown): T {
  if (isRecord(payload) && 'data' in payload) return payload.data as T;
  return payload as T;
}

function errorMessage(payload: unknown, fallback: string): string {
  if (isRecord(payload)) {
    if (typeof payload.message === 'string') return payload.message;
    if (isRecord(payload.error) && typeof payload.error.message === 'string') return payload.error.message;
    if (typeof payload.error === 'string') return payload.error;
  }
  return fallback;
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = WRITE_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: 'include',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    if (response.status === 204) return undefined as T;
    payload = await response.json().catch(() => null);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError(0, 'The ReviewBot API took too long to respond.');
    }
    throw new ApiError(0, 'Could not reach the ReviewBot API. Is the server running?');
  } finally {
    window.clearTimeout(timer);
  }
  if (!response.ok) {
    // A 401 on a data route means the session expired while the app was open.
    // Auth routes are exempt: /me is the login probe (handled as "signed
    // out"), and demo/logout must not bounce the user off the landing page.
    if (response.status === 401 && !path.startsWith('/api/auth/') && !isBundledDemoMode()) {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
    }
    throw new ApiError(response.status, errorMessage(payload, `Request failed (${response.status})`));
  }
  return unwrap<T>(payload);
}

function isConnectivityFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

/**
 * The demo dataset is loaded on demand so it stays out of the main bundle for
 * signed-in users and landing-page visitors.
 */
function loadDemoData() {
  return import('./demoData');
}

/**
 * Bundled-demo fallback: when demo mode is on (or the API is unreachable),
 * serve the seeded dataset and mark demo mode so the banner shows.
 * Auth failures (401/403) still surface so real sessions can re-login.
 */
async function withDemoFallback<T>(fetcher: () => Promise<T>, demoValue: () => Promise<T>): Promise<T> {
  if (isBundledDemoMode()) return demoValue();
  try {
    return await fetcher();
  } catch (error) {
    if (isConnectivityFailure(error)) {
      setBundledDemoMode(true, { persist: false });
      return demoValue();
    }
    throw error;
  }
}

function guardWrite(): void {
  if (isBundledDemoMode()) {
    throw new ApiError(403, 'Write actions are disabled in demo mode. Sign in with GitHub to make changes.');
  }
}

export const ZERO_REPO_STATS: RepoStats = { totalReviews: 0, criticalCount: 0,
  warningCount: 0, suggestionCount: 0, lastReviewAt: null };
export const DEFAULT_REPO_RULES: RepoRules = { autoReview: true, postSummaryComment: true,
  postInlineComments: true, enabledSeverities: ['critical', 'warning', 'suggestion'],
  ignorePaths: [], maxFilesPerReview: 50, customInstructions: '', fallbackRules: [] };
export const ZERO_ANALYTICS: Analytics = { totalReviews: 0, criticalCount: 0, warningCount: 0,
  suggestionCount: 0, cacheHitRate: 0, tokensSaved: 0, avgLatencyMs: 0, trend: [] };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Defensive: older/new-user payloads may carry stats:null / rules:null. */
export function normalizeRepo(repo: Repo): Repo {
  const raw = repo as Repo & { stats: RepoStats | null; rules: RepoRules | null };
  const stats = raw.stats as (RepoStats & { completedRuns?: number; totalRuns?: number }) | null;
  return { ...repo,
    stats: { totalReviews: num(stats?.totalReviews ?? stats?.completedRuns ?? stats?.totalRuns),
      criticalCount: num(stats?.criticalCount), warningCount: num(stats?.warningCount),
      suggestionCount: num(stats?.suggestionCount), lastReviewAt: stats?.lastReviewAt ?? null },
    rules: { ...DEFAULT_REPO_RULES, ...(raw.rules ?? {}),
      customInstructions: raw.rules?.customInstructions ?? '',
      fallbackRules: Array.isArray(raw.rules?.fallbackRules) ? raw.rules.fallbackRules : [] } };
}
export function normalizeAnalytics(data: Analytics | null | undefined): Analytics {
  if (!data) return { ...ZERO_ANALYTICS };
  return { totalReviews: num(data.totalReviews), criticalCount: num(data.criticalCount),
    warningCount: num(data.warningCount), suggestionCount: num(data.suggestionCount),
    cacheHitRate: num(data.cacheHitRate), tokensSaved: num(data.tokensSaved),
    avgLatencyMs: num(data.avgLatencyMs), trend: Array.isArray(data.trend) ? data.trend : [] };
}

export const api = {
  async getMe(): Promise<User | null> {
    if (isBundledDemoMode()) return (await loadDemoData()).demoUser;
    try {
      // Generous timeout: free-tier API cold starts exceed the demo-read budget,
      // and timing out here would falsely render a signed-in user as signed out.
      return await request<User>('/api/auth/me', undefined, WRITE_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
      if (isConnectivityFailure(error)) return null;
      throw error;
    }
  },

  async loginDemo(): Promise<User> {
    try {
      const user = await request<User>('/api/auth/demo', { method: 'POST' }, DEMO_READ_TIMEOUT_MS);
      setBundledDemoMode(false);
      return user;
    } catch {
      setBundledDemoMode(true);
      return (await loadDemoData()).demoUser;
    }
  },

  async logout(): Promise<void> {
    const wasBundledDemo = isBundledDemoMode();
    setBundledDemoMode(false);
    if (wasBundledDemo) return;
    await request<void>('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  },

  getRepos(): Promise<Repo[]> {
    return withDemoFallback(
      async () => (await request<Repo[]>('/api/repos', undefined, DEMO_READ_TIMEOUT_MS)).map(normalizeRepo),
      async () => (await loadDemoData()).demoRepos,
    );
  },

  async connectRepo(id: string): Promise<Repo> {
    guardWrite();
    return normalizeRepo(await request<Repo>(`/api/repos/${encodeURIComponent(id)}/connect`, { method: 'POST' }));
  },

  async patchRepo(id: string, patch: RepoPatch): Promise<Repo> {
    guardWrite();
    return normalizeRepo(await request<Repo>(`/api/repos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }));
  },

  async disconnectRepo(id: string): Promise<void> {
    guardWrite();
    await request<void>(`/api/repos/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getReviews(): Promise<Review[]> {
    return withDemoFallback(
      () => request<Review[]>('/api/reviews', undefined, DEMO_READ_TIMEOUT_MS),
      async () => (await loadDemoData()).demoReviews.map(({ comments: _comments, ...review }) => review),
    );
  },

  getReview(id: string): Promise<ReviewDetail> {
    return withDemoFallback(
      () => request<ReviewDetail>(`/api/reviews/${encodeURIComponent(id)}`, undefined, DEMO_READ_TIMEOUT_MS),
      async () => {
        const found = (await loadDemoData()).demoReviews.find((r) => r.id === id);
        if (!found) throw new ApiError(404, 'That review does not exist in the demo dataset.');
        return found;
      },
    );
  },

  async rerunReview(id: string): Promise<Review> {
    guardWrite();
    return request<Review>(`/api/reviews/${encodeURIComponent(id)}/rerun`, { method: 'POST' });
  },

  /** Generate (but do not apply) an auto-fix for one critical finding. LLM call — generous timeout. */
  async previewFix(reviewId: string, commentId: string): Promise<FixPreview> {
    guardWrite();
    return request<FixPreview>(
      `/api/reviews/${encodeURIComponent(reviewId)}/comments/${encodeURIComponent(commentId)}/fix/preview`,
      { method: 'POST' }, 120_000);
  },

  /** Commit a previously previewed fix to the PR head branch. */
  async applyFix(reviewId: string, commentId: string, preview: FixPreview): Promise<FixApplyResult> {
    guardWrite();
    return request<FixApplyResult>(
      `/api/reviews/${encodeURIComponent(reviewId)}/comments/${encodeURIComponent(commentId)}/fix/apply`,
      { method: 'POST', body: JSON.stringify({
        originalSnippet: preview.originalSnippet, fixedSnippet: preview.fixedSnippet,
        headSha: preview.headSha, fileSha: preview.fileSha }) }, 60_000);
  },

  getLlmSettings(): Promise<LlmSettings> {
    return request<LlmSettings>('/api/settings/llm', undefined, WRITE_TIMEOUT_MS);
  },

  async saveLlmSettings(input: { provider: LlmProvider; model: string; apiKey?: string }): Promise<LlmSettings> {
    guardWrite();
    return request<LlmSettings>('/api/settings/llm', { method: 'PUT', body: JSON.stringify(input) });
  },

  async deleteLlmKey(): Promise<LlmSettings> {
    guardWrite();
    return request<LlmSettings>('/api/settings/llm/key', { method: 'DELETE' });
  },

  async testLlmSettings(input: { provider: LlmProvider; model: string; apiKey?: string }):
    Promise<{ ok: boolean; provider: LlmProvider; model: string }> {
    guardWrite();
    return request('/api/settings/llm/test', { method: 'POST', body: JSON.stringify(input) }, 60_000);
  },

  getAnalytics(): Promise<Analytics> {
    return withDemoFallback(
      async () => normalizeAnalytics(
        await request<Analytics>('/api/analytics/overview', undefined, DEMO_READ_TIMEOUT_MS)),
      async () => (await loadDemoData()).demoAnalytics,
    );
  },
};
