import { Suspense } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { FlaskConical, FolderGit2, Github, LayoutDashboard, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GITHUB_SIGN_IN_URL, setBundledDemoMode } from '../lib/api';
import { cn } from '../lib/format';
import { ErrorBoundary } from './ErrorBoundary';
import { Logo, PageSkeleton, ThemeToggle } from './ui';

const navItems = [
  { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/app/repos', label: 'Repositories', icon: FolderGit2, end: false },
];

function DemoBanner() {
  const { isDemo, isBundledDemo } = useAuth();
  if (!isDemo) return null;
  return (
    <div className="border-b border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-amber-800 dark:text-amber-300 sm:px-6">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-bold">
          <FlaskConical className="h-4 w-4" /> Demo mode
        </span>
        <span className="text-amber-800/80 dark:text-amber-200/80">
          {isBundledDemo
            ? 'Showing the bundled seeded dataset — the API was unreachable or demo was chosen. Write actions are disabled.'
            : 'You are signed in with a demo account. Write actions are disabled.'}
        </span>
        <a href={GITHUB_SIGN_IN_URL} onClick={() => setBundledDemoMode(false)} className="ml-auto inline-flex items-center gap-1.5 font-semibold underline-offset-4 hover:underline">
          <Github className="h-4 w-4" /> Sign in with GitHub
        </a>
      </div>
    </div>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex max-w-[1440px]">
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-border bg-card/60 px-4 py-5 backdrop-blur lg:flex">
          <Link to="/" aria-label="ReviewBot home" className="px-2">
            <Logo />
          </Link>
          <nav className="mt-9 space-y-1" aria-label="Primary">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition',
                    isActive
                      ? 'bg-primary/10 text-primary dark:text-violet-300'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )
                }
              >
                <Icon className="h-[18px] w-[18px]" />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-auto rounded-2xl border border-border bg-muted/50 p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Review pipeline</p>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              Webhook → diff chunking → cached AI review → inline comments + summary on the PR.
            </p>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur">
            <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
              <Link to="/" className="lg:hidden" aria-label="ReviewBot home">
                <Logo compact />
              </Link>
              <nav className="flex items-center gap-1 lg:hidden" aria-label="Primary">
                {navItems.map(({ to, label, end }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={end}
                    className={({ isActive }) =>
                      cn(
                        'rounded-lg px-2.5 py-1.5 text-sm font-semibold transition',
                        isActive ? 'bg-primary/10 text-primary dark:text-violet-300' : 'text-muted-foreground hover:text-foreground',
                      )
                    }
                  >
                    {label}
                  </NavLink>
                ))}
              </nav>
              <div className="ml-auto flex items-center gap-2.5">
                <ThemeToggle />
                {user && (
                  <>
                    <span className="hidden items-center gap-2.5 sm:flex">
                      {user.avatarUrl ? (
                        <img src={user.avatarUrl} alt="" className="h-9 w-9 rounded-full border border-border object-cover" />
                      ) : (
                        <span className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-cyan-400 text-sm font-bold text-white">
                          {(user.displayName ?? user.githubLogin).slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <span className="leading-tight">
                        <span className="block max-w-[140px] truncate text-sm font-semibold">
                          {user.displayName ?? user.githubLogin}
                        </span>
                        <span className="block text-xs text-muted-foreground">@{user.githubLogin}</span>
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <LogOut className="h-4 w-4" />
                      <span className="hidden sm:inline">Sign out</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </header>
          <DemoBanner />
          <main className="mx-auto w-full max-w-7xl animate-fade-in px-4 py-6 sm:px-6 sm:py-8">
            {/* Route-level boundary + suspense: a crashing or slow view keeps
                the nav/header alive, and navigating away clears the error. */}
            <ErrorBoundary compact resetKeys={[pathname]}>
              <Suspense fallback={<PageSkeleton />}>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
      </div>
    </div>
  );
}
