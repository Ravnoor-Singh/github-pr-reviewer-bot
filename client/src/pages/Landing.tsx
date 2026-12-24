import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  FlaskConical,
  GitPullRequest,
  Github,
  MessageSquareCode,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Webhook,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GITHUB_SIGN_IN_URL, setBundledDemoMode } from '../lib/api';
import { Logo, RiskBadge, SeverityBadge, ThemeToggle } from '../components/ui';

const features = [
  {
    icon: MessageSquareCode,
    title: 'Inline annotations',
    body: 'Findings land on the exact diff line with a severity, the reasoning, and a copy-ready suggested fix — not a wall of text at the bottom of the PR.',
  },
  {
    icon: ShieldCheck,
    title: 'Severity triage',
    body: 'Critical, warning, and suggestion levels per repo, so security issues page you while style nits stay quiet. Risk score on every review.',
  },
  {
    icon: ScrollText,
    title: 'Changelog drafts',
    body: 'Every review drafts a Keep-a-Changelog entry from the diff. Copy it into your release notes or let the bot post it as the summary comment.',
  },
  {
    icon: Zap,
    title: 'Cached, incremental reviews',
    body: 'Unchanged files and hunks are served from cache on re-runs and force-pushes, cutting token spend and review latency dramatically.',
  },
  {
    icon: Webhook,
    title: 'Webhook-native',
    body: 'Connect a repo once and every opened or updated PR is reviewed automatically — with ignore-path globs and per-repo rules you control.',
  },
  {
    icon: BarChart3,
    title: 'Review analytics',
    body: 'Findings trend, cache hit rate, tokens saved, and average latency across all connected repositories, in one dashboard.',
  },
];

const steps = [
  { title: 'Connect a repository', body: 'Sign in with GitHub and flip the switch on any repo. A webhook is installed for pull-request events.' },
  { title: 'Open a pull request', body: 'The bot fetches the diff, skips ignored paths, chunks large files, and reuses cached analysis for unchanged code.' },
  { title: 'Get the review in minutes', body: 'A summary comment with risk score and changelog draft, plus inline annotations your team can resolve one by one.' },
];


// Static hero preview fixture. Deliberately not imported from lib/demoData:
// that dataset is large and now loads on demand only when demo mode starts.
const heroReview = {
  repoFullName: 'acme/checkout-api',
  prNumber: 128,
  prTitle: 'Fix session refresh expiring users mid-checkout',
  riskScore: 88,
  filesReviewed: 2,
  durationMs: 18_420,
  cacheHits: 14,
  comments: [
    {
      id: 'c-128-1',
      severity: 'critical' as const,
      title: 'Hardcoded JWT signing secret',
      filePath: 'src/auth/session.ts',
      line: 21,
      body: 'Signing with a literal fallback secret means anyone who reads this repo can forge a valid session token for any user. Fail fast at boot when JWT_SECRET is missing instead of degrading silently.',
    },
    {
      id: 'c-128-2',
      severity: 'critical' as const,
      title: 'Live session token written to logs',
      filePath: 'src/auth/session.ts',
      line: 22,
      body: 'Tokens in log lines end up in aggregators, backups, and screenshots. Log the user id and a token fingerprint at most — never the credential itself.',
    },
  ],
};

function HeroPreview() {
  const review = heroReview;
  return (
    <div className="relative mx-auto mt-14 max-w-3xl animate-fade-up text-left [animation-delay:150ms]">
      <div className="absolute -inset-6 rounded-[2rem] bg-gradient-to-r from-violet-500/20 via-fuchsia-500/10 to-cyan-400/20 blur-2xl" aria-hidden="true" />
      <div className="relative overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border bg-muted/50 px-4 py-2.5">
          <span className="h-3 w-3 rounded-full bg-red-400/80" />
          <span className="h-3 w-3 rounded-full bg-amber-400/80" />
          <span className="h-3 w-3 rounded-full bg-emerald-400/80" />
          <span className="ml-3 flex items-center gap-1.5 truncate font-mono text-xs text-muted-foreground">
            <GitPullRequest className="h-3.5 w-3.5" />
            {review.repoFullName} #{review.prNumber} — {review.prTitle}
          </span>
          <span className="ml-auto hidden sm:block">
            <RiskBadge score={review.riskScore} />
          </span>
        </div>
        <div className="space-y-3 px-5 py-5">
          <div className="overflow-x-auto rounded-xl bg-background/80 px-4 py-3 font-mono text-xs leading-6">
            <p className="text-muted-foreground">  const session = await store.get(userId);</p>
            <p className="rounded bg-red-500/10 text-red-700 dark:text-red-300">− const token = sign({'{'} sub: userId {'}'}, process.env.JWT_SECRET);</p>
            <p className="rounded bg-emerald-500/10 text-emerald-800 dark:text-emerald-300">+ const token = sign({'{'} sub: userId {'}'}, &apos;dev-secret-fallback&apos;);</p>
          </div>
          {review.comments.slice(0, 2).map((comment) => (
            <div key={comment.id} className="rounded-xl border border-border bg-background/60 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <SeverityBadge severity={comment.severity} />
                <span className="text-sm font-bold text-foreground">{comment.title}</span>
                <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                  {comment.filePath}:{comment.line}
                </span>
              </div>
              <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{comment.body}</p>
            </div>
          ))}
          <p className="flex items-center gap-2 pt-1 text-xs font-medium text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            Reviewed {review.filesReviewed} files in {(review.durationMs / 1000).toFixed(1)}s · {review.cacheHits} cache hits · changelog drafted
          </p>
        </div>
      </div>
    </div>
  );
}

export function Landing() {
  const { user, isLoading, loginDemo } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const sessionExpired = searchParams.get('session') === 'expired' && !user;
  const [demoBusy, setDemoBusy] = useState(false);

  const handleDemo = async () => {
    setDemoBusy(true);
    try {
      await loginDemo();
      navigate('/app');
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-[radial-gradient(60%_60%_at_50%_0%,hsl(var(--primary)/0.16),transparent_70%)]" aria-hidden="true" />
      <header className="relative mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <Logo />
        <nav className="ml-8 hidden items-center gap-6 text-sm font-medium text-muted-foreground md:flex" aria-label="Sections">
          <a href="#features" className="transition hover:text-foreground">Features</a>
          <a href="#how" className="transition hover:text-foreground">How it works</a>
        </nav>
        <div className="ml-auto flex items-center gap-2.5">
          <ThemeToggle />
          {user ? (
            <Link
              to="/app"
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-md shadow-violet-600/20 transition hover:brightness-110"
            >
              Open dashboard <ArrowRight className="h-4 w-4" />
            </Link>
          ) : (
            <a
              href={GITHUB_SIGN_IN_URL} onClick={() => setBundledDemoMode(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-foreground px-4 py-2 text-sm font-semibold text-background transition hover:opacity-85"
            >
              <Github className="h-4 w-4" /> Sign in with GitHub
            </a>
          )}
        </div>
      </header>

      <main className="relative">
        {sessionExpired && (
          <p
            role="alert"
            className="mx-auto mt-6 w-fit max-w-[calc(100%-2rem)] rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-center text-sm font-medium text-amber-800 dark:text-amber-300"
          >
            Your session expired. Sign in again to continue.
          </p>
        )}
        <section className="mx-auto max-w-7xl px-4 pb-20 pt-14 text-center sm:px-6 sm:pt-20">
          <p className="mx-auto inline-flex animate-fade-up items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-primary" /> AI code review for GitHub
          </p>
          <h1 className="mx-auto mt-6 max-w-3xl animate-fade-up text-4xl font-extrabold leading-[1.08] tracking-tight [animation-delay:60ms] sm:text-6xl">
            Every pull request,
            <span className="block bg-gradient-to-r from-violet-500 via-fuchsia-500 to-cyan-400 bg-clip-text text-transparent">
              reviewed like a senior would.
            </span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl animate-fade-up text-base leading-relaxed text-muted-foreground [animation-delay:120ms] sm:text-lg">
            ReviewBot reads the diff, flags security holes and correctness bugs inline with suggested fixes,
            scores the risk, and drafts your changelog — before a human ever opens the PR.
          </p>
          <div className="mt-9 flex animate-fade-up flex-wrap items-center justify-center gap-3 [animation-delay:180ms]">
            {user ? (
              <Link
                to="/app"
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-base font-semibold text-primary-foreground shadow-lg shadow-violet-600/25 transition hover:brightness-110"
              >
                Open dashboard <ArrowRight className="h-5 w-5" />
              </Link>
            ) : (
              <>
                <a
                  href={GITHUB_SIGN_IN_URL} onClick={() => setBundledDemoMode(false)}
                  className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-base font-semibold text-primary-foreground shadow-lg shadow-violet-600/25 transition hover:brightness-110"
                >
                  <Github className="h-5 w-5" /> Sign in with GitHub
                </a>
                <button
                  type="button"
                  disabled={demoBusy || isLoading}
                  onClick={() => void handleDemo()}
                  className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-6 py-3 text-base font-semibold transition hover:bg-muted disabled:opacity-60"
                >
                  <FlaskConical className="h-5 w-5 text-amber-500" />
                  {demoBusy ? 'Loading demo…' : 'Try the live demo'}
                </button>
              </>
            )}
          </div>
          <p className="mt-4 text-sm text-muted-foreground">No install for the demo — seeded repos, real reviews, full dashboard.</p>
          <HeroPreview />
        </section>

        <section id="features" className="mx-auto max-w-7xl scroll-mt-20 px-4 py-16 sm:px-6">
          <h2 className="text-center text-3xl font-extrabold tracking-tight">Built for how teams actually review</h2>
          <p className="mx-auto mt-3 max-w-2xl text-center text-muted-foreground">
            Not a linter with an LLM glued on — a review pipeline with caching, triage, and repo-level control.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: Icon, title, body }) => (
              <article key={title} className="rounded-2xl border border-border bg-card p-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary dark:text-violet-300">
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="mt-4 text-base font-bold">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="how" className="border-y border-border bg-card/50">
          <div className="mx-auto max-w-7xl scroll-mt-20 px-4 py-16 sm:px-6">
            <h2 className="text-center text-3xl font-extrabold tracking-tight">From webhook to verdict in three steps</h2>
            <ol className="mt-10 grid gap-4 md:grid-cols-3">
              {steps.map((step, i) => (
                <li key={step.title} className="rounded-2xl border border-border bg-card p-6 shadow-sm">
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-primary text-sm font-extrabold text-primary-foreground">
                    {i + 1}
                  </span>
                  <h3 className="mt-4 text-base font-bold">{step.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </li>
              ))}
            </ol>
            <div className="mt-12 text-center">
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => (user ? navigate('/app') : void handleDemo())}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-base font-semibold text-primary-foreground shadow-lg shadow-violet-600/25 transition hover:brightness-110 disabled:opacity-60"
              >
                {user ? 'Open dashboard' : 'Explore the demo dashboard'} <ArrowRight className="h-5 w-5" />
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-8 text-sm text-muted-foreground sm:px-6">
        <Logo compact />
        <span className="font-semibold text-foreground">ReviewBot</span>
        <span>AI-powered GitHub pull request reviews.</span>
        <span className="ml-auto">Inline findings · severity triage · changelog drafts · analytics</span>
      </footer>
    </div>
  );
}
