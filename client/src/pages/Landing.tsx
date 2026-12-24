import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, GitPullRequest, Github } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GITHUB_SIGN_IN_URL, setBundledDemoMode } from '../lib/api';
import { Logo, RiskBadge, SeverityBadge, ThemeToggle } from '../components/ui';

const features = [
  { title: 'Inline annotations', body: 'Findings land on the exact diff line with a severity, the reasoning, and a copy-ready suggested fix — not a wall of text at the bottom of the PR.' },
  { title: 'Severity triage', body: 'Critical, warning, and suggestion levels per repo, so security issues page you while style nits stay quiet. Risk score on every review.' },
  { title: 'Changelog drafts', body: 'Every review drafts a Keep-a-Changelog entry from the diff. Copy it into your release notes or let the bot post it as the summary comment.' },
  { title: 'Cached, incremental reviews', body: 'Unchanged files and hunks are served from cache on re-runs and force-pushes, cutting token spend and review latency.' },
  { title: 'Webhook-native', body: 'Connect a repo once and every opened or updated PR is reviewed automatically — with ignore-path globs and per-repo rules you control.' },
  { title: 'Review analytics', body: 'Findings trend, cache hit rate, tokens saved, and average latency across all connected repositories, in one dashboard.' },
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
    <div className="animate-fade-up text-left [animation-delay:150ms]">
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
          <span className="flex items-center gap-1.5 truncate font-mono text-xs text-muted-foreground">
            <GitPullRequest className="h-3.5 w-3.5" />
            {review.repoFullName} #{review.prNumber} — {review.prTitle}
          </span>
          <span className="ml-auto hidden sm:block">
            <RiskBadge score={review.riskScore} />
          </span>
        </div>
        <div className="space-y-3 px-4 py-4">
          <div className="overflow-x-auto rounded-md border border-border bg-background px-3 py-2.5 font-mono text-xs leading-6">
            <p className="text-muted-foreground">  const session = await store.get(userId);</p>
            <p className="bg-red-500/10 px-1 text-red-700 dark:text-red-300">− const token = sign({'{'} sub: userId {'}'}, process.env.JWT_SECRET);</p>
            <p className="bg-emerald-500/10 px-1 text-emerald-800 dark:text-emerald-300">+ const token = sign({'{'} sub: userId {'}'}, &apos;dev-secret-fallback&apos;);</p>
          </div>
          {review.comments.slice(0, 2).map((comment) => (
            <div key={comment.id} className="rounded-md border border-border px-3.5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <SeverityBadge severity={comment.severity} />
                <span className="text-sm font-semibold text-foreground">{comment.title}</span>
                <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                  {comment.filePath}:{comment.line}
                </span>
              </div>
              <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{comment.body}</p>
            </div>
          ))}
          <p className="flex items-center gap-2 pt-1 text-xs font-medium text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            <span className="font-mono text-[11px]">reviewed {review.filesReviewed} files in {(review.durationMs / 1000).toFixed(1)}s · {review.cacheHits} cache hits · changelog drafted</span>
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
      <header className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
        <Logo />
        <nav className="ml-8 hidden items-center gap-6 text-sm text-muted-foreground md:flex" aria-label="Sections">
          <a href="#features" className="transition hover:text-foreground">Features</a>
          <a href="#how" className="transition hover:text-foreground">How it works</a>
        </nav>
        <div className="ml-auto flex items-center gap-2.5">
          <ThemeToggle />
          {user ? (
            <Link
              to="/app"
              className="inline-flex items-center gap-2 rounded-md bg-foreground px-3.5 py-2 text-sm font-medium text-background transition hover:opacity-85"
            >
              Open dashboard <ArrowRight className="h-4 w-4" />
            </Link>
          ) : (
            <a
              href={GITHUB_SIGN_IN_URL} onClick={() => setBundledDemoMode(false)}
              className="inline-flex items-center gap-2 rounded-md bg-foreground px-3.5 py-2 text-sm font-medium text-background transition hover:opacity-85"
            >
              <Github className="h-4 w-4" /> Sign in with GitHub
            </a>
          )}
        </div>
      </header>

      <main>
        {sessionExpired && (
          <p
            role="alert"
            className="mx-auto mt-6 w-fit max-w-[calc(100%-2rem)] rounded-md border border-amber-500/40 px-4 py-2.5 text-center text-sm text-amber-800 dark:text-amber-300"
          >
            Your session expired. Sign in again to continue.
          </p>
        )}
        <section className="mx-auto max-w-6xl px-4 pb-16 pt-16 sm:px-6 sm:pt-24">
          <div className="grid items-start gap-12 lg:grid-cols-[1fr_1.1fr]">
            <div>
              <h1 className="animate-fade-up text-4xl font-semibold leading-[1.05] tracking-[-0.03em] [animation-delay:60ms] sm:text-5xl">
                Every pull request, reviewed like a senior would.
              </h1>
              <p className="mt-5 max-w-xl animate-fade-up text-base leading-relaxed text-muted-foreground [animation-delay:120ms]">
                ReviewBot reads the diff, flags security holes and correctness bugs inline with suggested fixes,
                scores the risk, and drafts your changelog — before a human ever opens the PR.
              </p>
              <div className="mt-8 flex animate-fade-up flex-wrap items-center gap-3 [animation-delay:180ms]">
                {user ? (
                  <Link to="/app" className="inline-flex items-center gap-2 rounded-md bg-foreground px-5 py-2.5 text-sm font-medium text-background transition hover:opacity-85">
                    Open dashboard <ArrowRight className="h-4 w-4" />
                  </Link>
                ) : (
                  <>
                    <a href={GITHUB_SIGN_IN_URL} onClick={() => setBundledDemoMode(false)} className="inline-flex items-center gap-2 rounded-md bg-foreground px-5 py-2.5 text-sm font-medium text-background transition hover:opacity-85">
                      <Github className="h-4 w-4" /> Sign in with GitHub
                    </a>
                    <button type="button" disabled={demoBusy || isLoading} onClick={() => void handleDemo()} className="inline-flex items-center gap-2 rounded-md border border-border px-5 py-2.5 text-sm font-medium transition hover:bg-muted disabled:opacity-60">
                      {demoBusy ? 'Loading demo…' : 'Try the live demo'}
                    </button>
                  </>
                )}
              </div>
              <p className="mt-4 font-mono text-[11px] text-muted-foreground">no install for the demo — seeded repos, real reviews, full dashboard</p>
            </div>
            <HeroPreview />
          </div>
        </section>

        <section id="features" className="border-t border-border">
          <div className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
            <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">Built for how teams actually review</h2>
            <p className="mt-3 max-w-2xl text-muted-foreground">
              Not a linter with an LLM glued on — a review pipeline with caching, triage, and repo-level control.
            </p>
            <div className="mt-10 grid border-t border-border sm:grid-cols-2 lg:grid-cols-3">
              {features.map(({ title, body }) => (
                <article key={title} className="border-b border-border py-6 sm:pr-6 lg:border-r lg:px-6 lg:[&:nth-child(3n)]:border-r-0 lg:[&:nth-child(3n+1)]:pl-0">
                  <h3 className="text-sm font-semibold">{title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="how" className="border-t border-border">
          <div className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
            <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">From webhook to verdict</h2>
            <ol className="mt-10 grid gap-8 md:grid-cols-3">
              {steps.map((step, i) => (
                <li key={step.title} className="border-t-2 border-foreground pt-4">
                  <p className="font-mono text-xs text-muted-foreground">{String(i + 1).padStart(2, '0')}</p>
                  <h3 className="mt-2 text-sm font-semibold">{step.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </li>
              ))}
            </ol>
            <div className="mt-12">
              <button type="button" disabled={demoBusy} onClick={() => (user ? navigate('/app') : void handleDemo())} className="inline-flex items-center gap-2 rounded-md bg-foreground px-5 py-2.5 text-sm font-medium text-background transition hover:opacity-85 disabled:opacity-60">
                {user ? 'Open dashboard' : 'Explore the demo dashboard'} <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 border-t border-border px-4 py-8 text-sm text-muted-foreground sm:px-6">
        <Logo compact />
        <span className="font-medium text-foreground">ReviewBot</span>
        <span>AI-powered GitHub pull request reviews.</span>
        <span className="ml-auto font-mono text-[11px]">inline findings · severity triage · changelog drafts · analytics</span>
      </footer>
    </div>
  );
}
