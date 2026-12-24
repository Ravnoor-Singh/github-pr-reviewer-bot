import { Suspense, lazy, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FolderGit2, GitPullRequest } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { cn, formatDuration, formatNumber, formatPercent, timeAgo } from '../lib/format';
import type { Review } from '../lib/types';
import { Card, EmptyState, ErrorState, PageSkeleton, RiskBadge, Skeleton, StatusBadge } from '../components/ui';

// Recharts (~400 kB) loads only when the charts section renders.
const OverviewCharts = lazy(() =>
  import('../components/OverviewCharts').then((m) => ({ default: m.OverviewCharts })),
);

interface StatDef {
  label: string;
  value: string;
  hint: string;
}

function CountChip({ value, tone, label }: { value: number; tone: string; label: string }) {
  return (
    <span title={`${value} ${label}`} className={cn('inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-mono text-[11px]', tone)}>
      {value} {label}
    </span>
  );
}

export function ReviewRow({ review }: { review: Review }) {
  return (
    <Link
      to={`/app/reviews/${review.id}`}
      className="group flex items-start gap-3 px-4 py-3.5 transition hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <GitPullRequest className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="truncate text-sm font-medium text-foreground group-hover:underline group-hover:underline-offset-4">
            {review.prTitle}
          </span>
          <StatusBadge status={review.status} />
          <RiskBadge score={review.riskScore} />
        </span>
        <span className="mt-1 block truncate text-[13px] text-muted-foreground">
          {review.repoFullName ?? 'repository'} · #{review.prNumber} by @{review.prAuthorLogin} · {timeAgo(review.createdAt)} ·{' '}
          {review.filesReviewed} files · <span className="text-emerald-600 dark:text-emerald-400">+{review.additions}</span>{' '}
          <span className="text-red-600 dark:text-red-400">−{review.deletions}</span>
        </span>
        <span className="mt-2 flex flex-wrap gap-1.5">
          <CountChip value={review.counts.critical} label="critical" tone="bg-red-500/10 text-red-600 dark:text-red-400" />
          <CountChip value={review.counts.warning} label="warnings" tone="bg-amber-500/10 text-amber-700 dark:text-amber-400" />
          <CountChip value={review.counts.suggestion} label="suggestions" tone="bg-sky-500/10 text-sky-700 dark:text-sky-400" />
        </span>
      </span>
      <ArrowRight className="mt-2 h-4 w-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-foreground" />
    </Link>
  );
}

export function Overview() {
  // Scope cached data to the signed-in account so demo/real (or a different
  // user) never sees the previous dataset from cache.
  const { user } = useAuth();
  const scope = user?.id ?? 'anon';
  const analyticsQuery = useQuery({ queryKey: ['analytics', scope], queryFn: () => api.getAnalytics() });
  const reviewsQuery = useQuery({ queryKey: ['reviews', scope], queryFn: () => api.getReviews() });
  const reposQuery = useQuery({ queryKey: ['repos', scope], queryFn: () => api.getRepos() });

  const [visibleReviews, setVisibleReviews] = useState(6);
  if (analyticsQuery.isLoading || reviewsQuery.isLoading || reposQuery.isLoading) return <PageSkeleton />;

  const error = analyticsQuery.error ?? reviewsQuery.error ?? reposQuery.error;
  if (error || !analyticsQuery.data || !reviewsQuery.data || !reposQuery.data) {
    return (
      <Card>
        <ErrorState
          message={error instanceof Error ? error.message : 'Could not load the overview.'}
          onRetry={() => {
            void analyticsQuery.refetch();
            void reviewsQuery.refetch();
            void reposQuery.refetch();
          }}
        />
      </Card>
    );
  }

  const analytics = analyticsQuery.data;
  const reviews = [...reviewsQuery.data].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const connectedRepos = reposQuery.data.filter((r) => r.isConnected);

  const stats: StatDef[] = [
    { label: 'Total reviews', value: formatNumber(analytics.totalReviews), hint: `${connectedRepos.length} connected repos` },
    { label: 'Critical', value: formatNumber(analytics.criticalCount), hint: 'security & correctness blockers' },
    { label: 'Warnings', value: formatNumber(analytics.warningCount), hint: 'should fix before merge' },
    { label: 'Suggestions', value: formatNumber(analytics.suggestionCount), hint: 'polish & maintainability' },
    { label: 'Cache hit rate', value: formatPercent(analytics.cacheHitRate), hint: 'unchanged code reused' },
    { label: 'Tokens saved', value: formatNumber(analytics.tokensSaved), hint: 'via diff-level caching' },
    { label: 'Avg review time', value: formatDuration(analytics.avgLatencyMs), hint: 'webhook to posted review' },
    { label: 'Repositories', value: `${connectedRepos.length}/${reposQuery.data.length}`, hint: 'connected & reviewing' },
  ];

  const severityData = [
    { name: 'Critical', value: analytics.criticalCount, color: '#ef4444' },
    { name: 'Warning', value: analytics.warningCount, color: '#f59e0b' },
    { name: 'Suggestion', value: analytics.suggestionCount, color: '#22c55e' },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review volume, findings by severity, and what the cache is saving you.
        </p>
      </div>

      <dl className="grid grid-cols-2 border-y border-border sm:grid-cols-4">
        {stats.map(({ label, value, hint }, i) => (
          <div key={label} className={cn('px-4 py-4', i % 4 !== 0 && 'sm:border-l sm:border-border', i >= 4 && 'border-t border-border', i % 2 === 1 && 'border-l border-border sm:border-l')}>
            <dt className="font-mono text-[11px] text-muted-foreground">{label}</dt>
            <dd className="mt-1 font-mono text-2xl font-medium tabular-nums tracking-tight">{value}</dd>
            <dd className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</dd>
          </div>
        ))}
      </dl>

      <Suspense
        fallback={
          <div className="grid gap-4 lg:grid-cols-3" aria-hidden="true">
            <Card className="p-5 lg:col-span-2">
              <Skeleton className="h-5 w-36" />
              <Skeleton className="mt-4 h-72 w-full" />
            </Card>
            <Card className="p-5">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="mt-4 h-56 w-full" />
            </Card>
          </div>
        }
      >
        <OverviewCharts trend={analytics.trend} severityData={severityData} />
      </Suspense>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Recent reviews</h2>
            <span className="font-mono text-xs text-muted-foreground">
              showing {Math.min(visibleReviews, reviews.length)} of {reviews.length}
            </span>
          </div>
          {reviews.length === 0 ? (
            <EmptyState
              title="No reviews yet"
              description="Connect a repository and open a pull request — the first review will land here."
              action={
                <Link to="/app/repos" className="inline-flex items-center gap-2 rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background transition hover:opacity-85">
                  Connect a repository <ArrowRight className="h-4 w-4" />
                </Link>
              }
            />
          ) : (
            <>
              <div className="divide-y divide-border">
                {reviews.slice(0, visibleReviews).map((review) => (
                  <ReviewRow key={review.id} review={review} />
                ))}
              </div>
              {visibleReviews < reviews.length && (
                <button
                  type="button"
                  onClick={() => setVisibleReviews((n) => n + 10)}
                  className="w-full border-t border-border px-4 py-3 text-sm font-medium transition hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  Show more reviews ({reviews.length - visibleReviews} remaining)
                </button>
              )}
            </>
          )}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Repositories</h2>
            <Link to="/app/repos" className="ml-auto inline-flex items-center gap-1 text-sm font-medium hover:underline hover:underline-offset-4">
              Manage <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {reposQuery.data.length === 0 ? (
            <EmptyState title="No repositories" description="Repositories from your GitHub account will appear here." />
          ) : (
            <ul className="divide-y divide-border">
              {reposQuery.data.map((repo) => (
                <li key={repo.id} className="px-4 py-3">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <FolderGit2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-[13px]">{repo.fullName}</span>
                    <span
                      className={cn(
                        'ml-auto shrink-0 font-mono text-[11px]',
                        repo.isConnected
                          ? 'text-primary'
                          : 'text-muted-foreground',
                      )}
                    >
                      {repo.isConnected ? 'Connected' : 'Not connected'}
                    </span>
                  </p>
                  <p className="mt-1 text-[13px] text-muted-foreground">
                    {repo.stats?.totalReviews ?? 0} reviews · webhook {repo.webhookStatus} · last {timeAgo(repo.lastWebhookAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
