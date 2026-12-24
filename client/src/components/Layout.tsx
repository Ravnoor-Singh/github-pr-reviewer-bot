import { Suspense } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { FlaskConical, FolderGit2, Github, LayoutDashboard, LogOut, Settings } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GITHUB_SIGN_IN_URL, setBundledDemoMode } from '../lib/api';
import { cn } from '../lib/format';
import { ErrorBoundary } from './ErrorBoundary';
import { Logo, PageSkeleton, ThemeToggle } from './ui';

const navItems = [
  { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/app/repos', label: 'Repositories', icon: FolderGit2, end: false },
  { to: '/app/settings', label: 'Settings', icon: Settings, end: false },
];

function DemoBanner() {
  const { isDemo, isBundledDemo } = useAuth();
  if (!isDemo) return null;
  return (
    <div className="border-b border-border bg-muted/60 px-4 py-2 text-foreground sm:px-6">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold">
          <FlaskConical className="h-4 w-4" /> Demo mode
        </span>
        <span className="text-muted-foreground">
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
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border px-3 py-4 lg:flex">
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
                    'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition',
                    isActive
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )
                }
              >
                <Icon className="h-[18px] w-[18px]" />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-auto border-t border-border px-2.5 pt-4">
            <p className="font-mono text-[11px] leading-relaxed text-muted-foreground">
              webhook → chunk → cache → review → inline comments
            </p>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-border bg-background">
            <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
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
                        'rounded-md px-2.5 py-1.5 text-sm font-medium transition',
                        isActive ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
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
                        <img src={user.avatarUrl} alt="" className="h-8 w-8 rounded-full border border-border object-cover" />
                      ) : (
                        <span className="grid h-8 w-8 place-items-center rounded-full bg-foreground text-sm font-semibold text-background">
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
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm font-medium text-muted-foreground hover:bg-muted transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
