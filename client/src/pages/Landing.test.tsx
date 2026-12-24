import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import type { User } from '../lib/types';

const authState = vi.hoisted(() => ({
  user: null as User | null,
  isLoading: false,
  isDemo: false,
  loginDemo: vi.fn(),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: authState.user,
    isLoading: authState.isLoading,
    isDemo: authState.isDemo,
    isBundledDemo: authState.isDemo,
    loginDemo: authState.loginDemo,
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../lib/api', () => ({
  GITHUB_SIGN_IN_URL: 'http://localhost:5000/api/auth/github',
  setBundledDemoMode: vi.fn(),
  api: {},
}));

import { Landing } from './Landing';

function renderLanding() {
  return render(
    <ThemeProvider>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/app" element={<div>Dashboard home</div>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const demoUser: User = {
  id: 'demo-user',
  githubLogin: 'demo-reviewer',
  displayName: 'Demo Reviewer',
  avatarUrl: null,
  role: 'demo',
  isDemo: true,
};

beforeEach(() => {
  authState.user = null;
  authState.isLoading = false;
  authState.isDemo = false;
  authState.loginDemo.mockReset();
  authState.loginDemo.mockResolvedValue(demoUser);
});

describe('Landing demo CTA', () => {
  it('shows GitHub sign-in and the demo CTA when signed out', () => {
    renderLanding();
    const signInLinks = screen.getAllByRole('link', { name: /sign in with github/i });
    expect(signInLinks.length).toBeGreaterThan(0);
    for (const link of signInLinks) {
      expect(link).toHaveAttribute('href', 'http://localhost:5000/api/auth/github');
    }
    expect(screen.getByRole('button', { name: /try the live demo/i })).toBeEnabled();
    expect(screen.queryByRole('link', { name: /open dashboard/i })).not.toBeInTheDocument();
  });

  it('clicking "Try the live demo" logs into the demo and navigates to /app', async () => {
    const user = userEvent.setup();
    renderLanding();
    await user.click(screen.getByRole('button', { name: /try the live demo/i }));
    expect(authState.loginDemo).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Dashboard home')).toBeInTheDocument();
  });

  it('shows a busy state while the demo login is in flight', async () => {
    let resolveLogin: (user: User) => void = () => undefined;
    authState.loginDemo.mockImplementation(
      () => new Promise<User>((resolve) => { resolveLogin = resolve; }),
    );
    const user = userEvent.setup();
    renderLanding();
    await user.click(screen.getByRole('button', { name: /try the live demo/i }));
    const busy = await screen.findByRole('button', { name: /loading demo/i });
    expect(busy).toBeDisabled();
    resolveLogin(demoUser);
    expect(await screen.findByText('Dashboard home')).toBeInTheDocument();
  });

  it('the footer demo CTA also starts the demo', async () => {
    const user = userEvent.setup();
    renderLanding();
    await user.click(screen.getByRole('button', { name: /explore the demo dashboard/i }));
    await waitFor(() => expect(authState.loginDemo).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Dashboard home')).toBeInTheDocument();
  });

  it('signed-in users get "Open dashboard" instead of the demo CTA', () => {
    authState.user = { ...demoUser, id: 'user-1', githubLogin: 'alice', role: 'user', isDemo: false };
    renderLanding();
    expect(screen.getAllByRole('link', { name: /open dashboard/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /try the live demo/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /sign in with github/i })).not.toBeInTheDocument();
  });
});
