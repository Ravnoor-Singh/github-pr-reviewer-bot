import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReviewDetail as ReviewDetailData, User } from '../lib/types';

const authState = vi.hoisted(() => ({
  user: null as User | null,
  isDemo: false,
}));

const apiMock = vi.hoisted(() => ({
  getReview: vi.fn(),
  getReviews: vi.fn(),
  rerunReview: vi.fn(),
  previewFix: vi.fn(),
  applyFix: vi.fn(),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: authState.user,
    isLoading: false,
    isDemo: authState.isDemo,
    isBundledDemo: authState.isDemo,
    loginDemo: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../lib/api', () => ({
  GITHUB_SIGN_IN_URL: 'http://localhost:5000/api/auth/github',
  setBundledDemoMode: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
  api: apiMock,
}));

import { ReviewDetail } from './ReviewDetail';

const review: ReviewDetailData = {
  id: 'rev-1',
  repositoryId: 'repo-1',
  repoFullName: 'acme/checkout-api',
  prNumber: 42,
  prTitle: 'Harden session handling',
  prAuthorLogin: 'alice',
  prUrl: 'https://github.com/acme/checkout-api/pull/42',
  baseRef: 'main',
  headRef: 'feature/sessions',
  headSha: '0123456789abcdef0123456789abcdef01234567',
  status: 'completed',
  summary: 'Mostly solid, one critical issue.',
  changelog: '### Changed\n- Session handling',
  riskScore: 72,
  counts: { critical: 1, warning: 1, suggestion: 1, total: 3 },
  filesReviewed: 2,
  filesSkipped: 0,
  additions: 20,
  deletions: 5,
  cacheHits: 3,
  cacheMisses: 1,
  durationMs: 4200,
  createdAt: new Date().toISOString(),
  isDemo: false,
  comments: [
    {
      id: 'c-1',
      filePath: 'src/auth.ts',
      line: 10,
      severity: 'critical',
      category: 'security',
      title: 'Hardcoded secret',
      body: 'A literal secret is committed.',
      suggestion: null,
    },
    {
      id: 'c-2',
      filePath: 'src/auth.ts',
      line: 20,
      severity: 'warning',
      category: 'correctness',
      title: 'Missing expiry check',
      body: 'Tokens never expire.',
      suggestion: null,
    },
    {
      id: 'c-3',
      filePath: 'src/util.ts',
      line: 5,
      severity: 'suggestion',
      category: 'style',
      title: 'Rename helper',
      body: 'Name is unclear.',
      suggestion: null,
    },
  ],
};

function renderReviewDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={['/app/reviews/rev-1']}>
        <Routes>
          <Route path="/app/reviews/:id" element={<ReviewDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  authState.user = {
    id: 'user-1',
    githubLogin: 'alice',
    displayName: 'Alice',
    avatarUrl: null,
    role: 'user',
    isDemo: false,
  };
  authState.isDemo = false;
  apiMock.getReview.mockReset().mockResolvedValue(review);
  apiMock.rerunReview.mockReset().mockResolvedValue(review);
  apiMock.getReviews.mockReset().mockResolvedValue([]);
  apiMock.previewFix.mockReset().mockResolvedValue({
    commentId: 'c-1',
    filePath: 'src/auth.ts',
    line: 10,
    title: 'Hardcoded secret',
    explanation: 'Read the secret from the environment instead of a literal.',
    originalSnippet: "const secret = 'literal';",
    fixedSnippet: 'const secret = process.env.JWT_SECRET!;',
    headRef: 'feature/sessions',
    headSha: 'a'.repeat(40),
    fileSha: 'b'.repeat(40),
  });
  apiMock.applyFix.mockReset().mockResolvedValue({
    commentId: 'c-1',
    fixStatus: 'applied',
    fixCommitSha: 'c'.repeat(40),
    commitUrl: 'https://github.com/acme/checkout-api/commit/' + 'c'.repeat(40),
    fixedAt: new Date().toISOString(),
    reReviewQueued: true,
  });
});

describe('Review Detail severity filtering', () => {
  it('shows all findings by default', async () => {
    renderReviewDetail();
    expect(await screen.findByText('Hardcoded secret')).toBeInTheDocument();
    expect(screen.getByText('Missing expiry check')).toBeInTheDocument();
    expect(screen.getByText('Rename helper')).toBeInTheDocument();
    expect(screen.getByText(/3 of 3/)).toBeInTheDocument();
    expect(apiMock.getReview).toHaveBeenCalledWith('rev-1');
  });

  it('Critical filter shows only critical findings', async () => {
    const user = userEvent.setup();
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    await user.click(screen.getByRole('tab', { name: /critical/i }));
    expect(screen.getByText('Hardcoded secret')).toBeInTheDocument();
    expect(screen.queryByText('Missing expiry check')).not.toBeInTheDocument();
    expect(screen.queryByText('Rename helper')).not.toBeInTheDocument();
    expect(screen.getByText(/1 of 3/)).toBeInTheDocument();
  });

  it('Warning and Suggestion filters each isolate their severity', async () => {
    const user = userEvent.setup();
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');

    await user.click(screen.getByRole('tab', { name: /warning/i }));
    expect(screen.getByText('Missing expiry check')).toBeInTheDocument();
    expect(screen.queryByText('Hardcoded secret')).not.toBeInTheDocument();
    expect(screen.queryByText('Rename helper')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /suggestion/i }));
    expect(screen.getByText('Rename helper')).toBeInTheDocument();
    expect(screen.queryByText('Missing expiry check')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /all findings/i }));
    expect(screen.getByText('Hardcoded secret')).toBeInTheDocument();
    expect(screen.getByText('Missing expiry check')).toBeInTheDocument();
    expect(screen.getByText('Rename helper')).toBeInTheDocument();
  });

  it('marks the active severity tab as selected', async () => {
    const user = userEvent.setup();
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    const criticalTab = screen.getByRole('tab', { name: /critical/i });
    expect(criticalTab).toHaveAttribute('aria-selected', 'false');
    await user.click(criticalTab);
    expect(criticalTab).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Review Detail re-run guard', () => {
  it('demo mode disables re-run', async () => {
    authState.isDemo = true;
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    expect(screen.getByRole('button', { name: /re-run review/i })).toBeDisabled();
    expect(apiMock.rerunReview).not.toHaveBeenCalled();
  });

  it('signed-in user can queue a re-run', async () => {
    const user = userEvent.setup();
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    await user.click(screen.getByRole('button', { name: /re-run review/i }));
    await waitFor(() => expect(apiMock.rerunReview).toHaveBeenCalledWith('rev-1'));
    expect(await screen.findByText(/re-run queued/i)).toBeInTheDocument();
  });

  it('polls after re-run and navigates to the new review verdict', async () => {
    const user = userEvent.setup();
    const newer = {
      ...review,
      id: 'rev-2',
      summary: 'Fresh verdict after re-run.',
      createdAt: new Date(Date.now() + 60_000).toISOString(),
      comments: [],
    };
    apiMock.getReview.mockImplementation(async (id: string) => (id === 'rev-2' ? newer : review));
    apiMock.getReviews.mockResolvedValue([newer]);
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    await user.click(screen.getByRole('button', { name: /re-run review/i }));
    expect(await screen.findByText('Fresh verdict after re-run.')).toBeInTheDocument();
    expect(screen.queryByText(/re-run queued/i)).not.toBeInTheDocument();
  });
});

describe('Review Detail auto-fix', () => {
  it('shows Auto-fix only on the critical finding', async () => {
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    expect(screen.getAllByRole('button', { name: /auto-fix/i })).toHaveLength(1);
  });

  it('demo mode disables Auto-fix', async () => {
    authState.isDemo = true;
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    expect(screen.getByRole('button', { name: /auto-fix/i })).toBeDisabled();
  });

  it('previews first, then commits on confirm and shows the fixed badge', async () => {
    const user = userEvent.setup();
    renderReviewDetail();
    await screen.findByText('Hardcoded secret');
    await user.click(screen.getByRole('button', { name: /auto-fix/i }));
    expect(await screen.findByText(/read the secret from the environment/i)).toBeInTheDocument();
    expect(apiMock.previewFix).toHaveBeenCalledWith('rev-1', 'c-1');
    expect(apiMock.applyFix).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /apply fix & commit/i }));
    expect(await screen.findByText(/fix committed to the pr branch/i)).toBeInTheDocument();
    expect(apiMock.applyFix).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /done/i }));
    expect(await screen.findByText(/fixed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /auto-fix/i })).not.toBeInTheDocument();
  });
});
