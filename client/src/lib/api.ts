import { demoAnalytics, demoRepos, demoReviews, demoUser } from './demoData';
import type { Analytics, Repo, RepoPatch, Review, ReviewDetail, User } from './types';

const rawBase =
  import.meta.env.VITE_API_BASE_URL ??
  import.meta.env.VITE_API_URL?.replace(/\/api(\/v1)?\/?$/, '') ??
  'http://localhost:5000';

export const API_BASE_URL = rawBase.replace(/\/$/, '');
export const GITHUB_SIGN_IN_URL = `${API_BASE_URL}/api/auth/github`;

const DEMO_KEY = 'reviewbot-demo-mode';
export const DEMO_CHANGE_EVENT = 'reviewbot-demo-change';

export function isBundledDemoMode(): boolean {
  try {
    return window.localStorage.getItem(DEMO_KEY) === '1';
  } catch {
    return false;
  }
}

export function setBundledDemoMode(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(DEMO_KEY, '1');
    else window.localStorage.removeItem(DEMO_KEY);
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError(0, 'Could not reach the ReviewBot API. Is the server running?');
  }
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, errorMessage(payload, `Request failed (${response.status})`));
  }
  return unwrap<T>(payload);
}

function isConnectivityFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

/**
 * Bundled-demo fallback: when demo mode is on (or the API is unreachable),
 * serve the seeded dataset and mark demo mode so the banner shows.
 * Auth failures (401/403) still surface so real sessions can re-login.
 */
async function withDemoFallback<T>(fetcher: () => Promise<T>, demoValue: () => T): Promise<T> {
  if (isBundledDemoMode()) return demoValue();
  try {
    return await fetcher();
  } catch (error) {
    if (isConnectivityFailure(error)) {
      setBundledDemoMode(true);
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

export const api = {
  async getMe(): Promise<User | null> {
    if (isBundledDemoMode()) return demoUser;
    try {
      return await request<User>('/api/auth/me');
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
      if (isConnectivityFailure(error)) return null;
      throw error;
    }
  },

  async loginDemo(): Promise<User> {
    try {
      const user = await request<User>('/api/auth/demo', { method: 'POST' });
      setBundledDemoMode(false);
      return user;
    } catch {
      setBundledDemoMode(true);
      return demoUser;
    }
  },

  async logout(): Promise<void> {
    const wasBundledDemo = isBundledDemoMode();
    setBundledDemoMode(false);
    if (wasBundledDemo) return;
    await request<void>('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  },

  getRepos(): Promise<Repo[]> {
    return withDemoFallback(() => request<Repo[]>('/api/repos'), () => demoRepos);
  },

  async connectRepo(id: string): Promise<Repo> {
    guardWrite();
    return request<Repo>(`/api/repos/${encodeURIComponent(id)}/connect`, { method: 'POST' });
  },

  async patchRepo(id: string, patch: RepoPatch): Promise<Repo> {
    guardWrite();
    return request<Repo>(`/api/repos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  async disconnectRepo(id: string): Promise<void> {
    guardWrite();
    await request<void>(`/api/repos/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getReviews(): Promise<Review[]> {
    return withDemoFallback(
      () => request<Review[]>('/api/reviews'),
      () => demoReviews.map(({ comments: _comments, ...review }) => review),
    );
  },

  getReview(id: string): Promise<ReviewDetail> {
    return withDemoFallback(
      () => request<ReviewDetail>(`/api/reviews/${encodeURIComponent(id)}`),
      () => {
        const found = demoReviews.find((r) => r.id === id);
        if (!found) throw new ApiError(404, 'That review does not exist in the demo dataset.');
        return found;
      },
    );
  },

  async rerunReview(id: string): Promise<Review> {
    guardWrite();
    return request<Review>(`/api/reviews/${encodeURIComponent(id)}/rerun`, { method: 'POST' });
  },

  getAnalytics(): Promise<Analytics> {
    return withDemoFallback(() => request<Analytics>('/api/analytics/overview'), () => demoAnalytics);
  },
};
