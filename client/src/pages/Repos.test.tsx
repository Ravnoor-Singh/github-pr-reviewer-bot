import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Repo, User } from '../lib/types';

const authState = vi.hoisted(() => ({
  user: null as User | null,
  isDemo: false,
}));

const apiMock = vi.hoisted(() => ({
  getRepos: vi.fn(),
  connectRepo: vi.fn(),
  patchRepo: vi.fn(),
  disconnectRepo: vi.fn(),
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
  api: apiMock,
}));

import { Repos } from './Repos';

function makeRepo(overrides: Partial<Repo>): Repo {
  return {
    id: 'repo-1',
    githubRepoId: 101,
    ownerLogin: 'acme',
    name: 'checkout-api',
    fullName: 'acme/checkout-api',
    isPrivate: true,
    defaultBranch: 'main',
    htmlUrl: 'https://github.com/acme/checkout-api',
    isConnected: true,
    reviewEnabled: true,
    webhookStatus: 'active',
    lastWebhookAt: null,
    rules: {
      autoReview: true,
      postSummaryComment: true,
      postInlineComments: true,
      enabledSeverities: ['critical', 'warning', 'suggestion'],
      ignorePaths: [],
      maxFilesPerReview: 50,
      customInstructions: '',
    },
    stats: { totalReviews: 10, criticalCount: 1, warningCount: 2, suggestionCount: 3 },
    isDemo: false,
    ...overrides,
  };
}

const repos: Repo[] = [
  makeRepo({ id: 'repo-1', fullName: 'acme/checkout-api', name: 'checkout-api', isConnected: true }),
  makeRepo({
    id: 'repo-2',
    githubRepoId: 102,
    fullName: 'acme/web-dashboard',
    name: 'web-dashboard',
    htmlUrl: 'https://github.com/acme/web-dashboard',
    isConnected: true,
  }),
  makeRepo({
    id: 'repo-3',
    githubRepoId: 103,
    fullName: 'acme/mobile-app',
    name: 'mobile-app',
    htmlUrl: 'https://github.com/acme/mobile-app',
    isConnected: false,
    reviewEnabled: false,
    webhookStatus: 'inactive',
  }),
];

function renderRepos() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Repos />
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
  apiMock.getRepos.mockReset().mockResolvedValue(repos);
  apiMock.connectRepo.mockReset().mockResolvedValue(repos[2]);
  apiMock.patchRepo.mockReset().mockResolvedValue(repos[0]);
  apiMock.disconnectRepo.mockReset().mockResolvedValue(undefined);
});

describe('Repositories filtering', () => {
  it('lists all repositories with a connected count', async () => {
    renderRepos();
    expect(await screen.findByText('acme/checkout-api')).toBeInTheDocument();
    expect(screen.getByText('acme/web-dashboard')).toBeInTheDocument();
    expect(screen.getByText('acme/mobile-app')).toBeInTheDocument();
    expect(screen.getByText(/2 of 3 connected/i)).toBeInTheDocument();
  });

  it('"Connected" tab hides disconnected repos', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/mobile-app');
    await user.click(screen.getByRole('tab', { name: 'Connected' }));
    expect(screen.getByText('acme/checkout-api')).toBeInTheDocument();
    expect(screen.queryByText('acme/mobile-app')).not.toBeInTheDocument();
  });

  it('"Not connected" tab shows only disconnected repos', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/checkout-api');
    await user.click(screen.getByRole('tab', { name: 'Not connected' }));
    expect(screen.getByText('acme/mobile-app')).toBeInTheDocument();
    expect(screen.queryByText('acme/checkout-api')).not.toBeInTheDocument();
    expect(screen.queryByText('acme/web-dashboard')).not.toBeInTheDocument();
  });

  it('search filters by repository name', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/checkout-api');
    await user.type(screen.getByLabelText(/search repositories/i), 'mobile');
    expect(screen.getByText('acme/mobile-app')).toBeInTheDocument();
    expect(screen.queryByText('acme/checkout-api')).not.toBeInTheDocument();
  });

  it('shows an empty state with a reset when nothing matches', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/checkout-api');
    await user.type(screen.getByLabelText(/search repositories/i), 'zzz-no-match');
    expect(await screen.findByText(/nothing matches that search/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('acme/checkout-api')).toBeInTheDocument();
  });
});

describe('Repositories demo read-only guard', () => {
  beforeEach(() => {
    authState.isDemo = true;
    authState.user = {
      id: 'demo-user',
      githubLogin: 'demo-reviewer',
      displayName: 'Demo Reviewer',
      avatarUrl: null,
      role: 'demo',
      isDemo: true,
    };
  });

  it('disables connect/disconnect/toggle and labels the workspace read-only', async () => {
    renderRepos();
    await screen.findByText('acme/checkout-api');

    expect(screen.getAllByText(/read-only in demo mode/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /connect repository/i })).toBeDisabled();
    for (const button of screen.getAllByRole('button', { name: /^disconnect$/i })) {
      expect(button).toBeDisabled();
    }
    for (const toggle of screen.getAllByRole('switch', { name: /auto-review for/i })) {
      expect(toggle).toBeDisabled();
    }
    expect(apiMock.connectRepo).not.toHaveBeenCalled();
    expect(apiMock.patchRepo).not.toHaveBeenCalled();
    expect(apiMock.disconnectRepo).not.toHaveBeenCalled();
  });
});

describe('Repositories write actions (signed-in user)', () => {
  it('connect button calls the API for a disconnected repo', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/mobile-app');
    const connect = screen.getByRole('button', { name: /connect repository/i });
    expect(connect).toBeEnabled();
    await user.click(connect);
    await waitFor(() => expect(apiMock.connectRepo).toHaveBeenCalledWith('repo-3'));
  });

  it('auto-review toggle patches the repo', async () => {
    const user = userEvent.setup();
    renderRepos();
    await screen.findByText('acme/checkout-api');
    await user.click(screen.getByRole('switch', { name: /auto-review for acme\/checkout-api/i }));
    await waitFor(() =>
      expect(apiMock.patchRepo).toHaveBeenCalledWith('repo-1', { reviewEnabled: false }),
    );
  });
});
