import { describe, it, expect } from 'vitest';
import { normalizeAnalytics, normalizeRepo, ZERO_ANALYTICS } from './api';
import type { Repo } from './types';

describe('new-user null payloads (regression: totalReviews crash)', () => {
  it('normalizeRepo fills zeroed stats and default rules when server sends null', () => {
    const repo = { id: 'gh-1', fullName: 'acme/new', stats: null, rules: null } as unknown as Repo;
    const out = normalizeRepo(repo);
    expect(out.stats.totalReviews).toBe(0);
    expect(out.stats.criticalCount).toBe(0);
    expect(out.rules.autoReview).toBe(true);
    expect(out.rules.maxFilesPerReview).toBe(50);
  });
  it('normalizeAnalytics returns zeroed object for null', () => {
    expect(normalizeAnalytics(null)).toEqual(ZERO_ANALYTICS);
    expect(normalizeAnalytics(undefined).totalReviews).toBe(0);
  });
});
