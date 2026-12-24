import { Suspense, lazy, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileSearch,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  RefreshCw,
  ScrollText,
  Sparkles,
  Timer,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { cn, formatDate, formatDuration, shortSha, timeAgo } from '../lib/format';
import type { Severity } from '../lib/types';
import { CommentCard, copyText } from '../components/CommentCard';

// The diff viewer is below the fold and only needed when a diff was stored.
const DiffViewer = lazy(() =>
  import('../components/DiffViewer').then((m) => ({ default: m.DiffViewer })),
);
import { Button, Card, EmptyState, ErrorState, PageSkeleton, RiskBadge, Skeleton, StatusBadge, severityStyles } from '../components/ui';

type SeverityFilter = Severity | 'all';

export function ReviewDetail() {
  const { id = '' } = useParams<{ id: string }>();
  const { isDemo, user } = useAuth();
  const scope = user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<SeverityFilter>('all');
  const [changelogCopied, setChangelogCopied] = useState(false);
  const [rerunMessage, setRerunMessage] = useState<string | null>(null);

  const reviewQuery = useQuery({
    queryKey: ['review', scope, id],
    queryFn: () => api.getReview(id),
    enabled: id.length > 0,
  });

  const rerunMutation = useMutation({
    mutationFn: () => api.rerunReview(id),
    onSuccess: () => {
      setRerunMessage('Re-run queued — this page will refresh with the new verdict.');
      void queryClient.invalidateQueries({ queryKey: ['review', scope, id] });
      void queryClient.invalidateQueries({ queryKey: ['reviews'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (error) => {
      setRerunMessage(error instanceof Error ? error.message : 'Re-run failed. Please try again.');
    },
  });

  const review = reviewQuery.data;
  const comments = useMemo(() => review?.comments ?? [], [review]);
  const visibleComments = useMemo(
    () => (filter === 'all' ? comments : comments.filter((c) => c.severity === filter)),
    [comments, filter],
  );

  if (reviewQuery.isLoading) return <PageSkeleton />;

  if (reviewQuery.isError || !review) {
    return (
      <div className="space-y-5">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-foreground transition hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to overview
        </Link>
        <Card>
          <ErrorState
            message={
              reviewQuery.error instanceof Error ? reviewQuery.error.message : 'That review could not be loaded.'
            }
            onRetry={() => void reviewQuery.refetch()}
          />
        </Card>
      </div>
    );
  }

  const filterOptions: Array<{ value: SeverityFilter; label: string; count: number }> = [
    { value: 'all', label: 'All findings', count: comments.length },
    { value: 'critical', label: 'Critical', count: review.counts.critical },
    { value: 'warning', label: 'Warning', count: review.counts.warning },
    { value: 'suggestion', label: 'Suggestion', count: review.counts.suggestion },
  ];

  const cacheTotal = review.cacheHits + review.cacheMisses;
  const cacheRate = cacheTotal > 0 ? Math.round((review.cacheHits / cacheTotal) * 100) : 0;

  const copyChangelog = async () => {
    if (!review.changelog) return;
    if (await copyText(review.changelog)) {
      setChangelogCopied(true);
      window.setTimeout(() => setChangelogCopied(false), 1800);
    }
  };

  const meta: Array<{ label: string; value: string }> = [
    { label: 'Files reviewed', value: `${review.filesReviewed} (${review.filesSkipped} skipped)` },
    { label: 'Diff size', value: `+${review.additions} / −${review.deletions}` },
    { label: 'Duration', value: formatDuration(review.durationMs) },
    { label: 'Cache', value: `${review.cacheHits} hits · ${review.cacheMisses} misses (${cacheRate}%)` },
    { label: 'Reviewed', value: `${formatDate(review.createdAt)} · ${timeAgo(review.createdAt)}` },
  ];

  return (
    <div className="space-y-6">
      <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-foreground transition hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back to overview
      </Link>

      <div className="flex flex-wrap items-start gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary dark:text-violet-300">
          <GitPullRequest className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-extrabold leading-tight tracking-tight sm:text-2xl">{review.prTitle}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span className="font-mono text-[13px] font-semibold text-foreground">
              {review.repoFullName ?? 'repository'} #{review.prNumber}
            </span>
            <span>by @{review.prAuthorLogin}</span>
            <span className="inline-flex items-center gap-1">
              <GitBranch className="h-3.5 w-3.5" />
              <span className="font-mono text-[13px]">{review.headRef}</span> →{' '}
              <span className="font-mono text-[13px]">{review.baseRef}</span>
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[13px]">
              <GitCommitHorizontal className="h-3.5 w-3.5" /> {shortSha(review.headSha)}
            </span>
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatusBadge status={review.status} />
            <RiskBadge score={review.riskScore} />
            {filterOptions.slice(1).map((option) => (
              <span
                key={option.value}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-bold',
                  severityStyles[option.value as Severity].badge,
                )}
              >
                {option.count} {option.label.toLowerCase()}
                {option.count === 1 ? '' : 's'}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={review.prUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-sm font-semibold transition hover:bg-muted"
          >
            <ExternalLink className="h-4 w-4" /> View PR
          </a>
          <Button
            disabled={isDemo || rerunMutation.isPending}
            title={isDemo ? 'Disabled in demo mode — sign in with GitHub to re-run' : undefined}
            onClick={() => {
              setRerunMessage(null);
              rerunMutation.mutate();
            }}
          >
            <RefreshCw className={cn('h-4 w-4', rerunMutation.isPending && 'animate-spin')} />
            {rerunMutation.isPending ? 'Queueing…' : 'Re-run review'}
          </Button>
        </div>
      </div>

      {rerunMessage && (
        <p role="status" className="rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium">
          {rerunMessage}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Sparkles className="h-[18px] w-[18px] text-primary" /> Review summary
          </h2>
          <p className="mt-2.5 whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
            {review.summary ?? 'No summary was generated for this review.'}
          </p>
          <div className="mt-5">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Risk score</span>
              <span>{Math.round(review.riskScore)} / 100</span>
            </div>
            <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={Math.round(review.riskScore)} aria-valuemin={0} aria-valuemax={100} aria-label="Risk score">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  review.riskScore >= 70 ? 'bg-red-500' : review.riskScore >= 40 ? 'bg-amber-500' : 'bg-emerald-500',
                )}
                style={{ width: `${Math.min(100, Math.max(0, review.riskScore))}%` }}
              />
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-bold">Run details</h2>
          <dl className="mt-3 space-y-2.5">
            {meta.map((item) => (
              <div key={item.label} className="flex items-baseline justify-between gap-3 text-sm">
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd className="text-right font-semibold">{item.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 flex items-center gap-1.5 border-t border-border pt-3.5 text-[13px] text-muted-foreground">
            <Zap className="h-3.5 w-3.5 text-emerald-500" />
            {cacheRate}% of this review was served from cache.
            <Timer className="ml-2 h-3.5 w-3.5" /> {formatDuration(review.durationMs)}
          </p>
        </Card>
      </div>

      {review.changelog && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3.5">
            <ScrollText className="h-[18px] w-[18px] text-primary" />
            <h2 className="text-base font-bold">Changelog draft</h2>
            <span className="text-[13px] text-muted-foreground">Generated from this diff — paste into your release notes.</span>
            <Button variant="secondary" className="ml-auto" onClick={() => void copyChangelog()}>
              {changelogCopied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
              {changelogCopied ? 'Copied!' : 'Copy changelog'}
            </Button>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap px-5 py-4 font-mono text-[13px] leading-relaxed text-muted-foreground">
            {review.changelog}
          </pre>
        </Card>
      )}

      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
            <FileSearch className="h-5 w-5 text-primary" /> Findings
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">
              {visibleComments.length} of {comments.length}
            </span>
          </h2>
          <div className="ml-auto flex flex-wrap gap-1.5" role="tablist" aria-label="Filter findings by severity">
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filter === option.value}
                onClick={() => setFilter(option.value)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  filter === option.value
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground',
                )}
              >
                {option.value !== 'all' && (
                  <span className={cn('h-2 w-2 rounded-full', severityStyles[option.value].dot)} />
                )}
                {option.label}
                <span className={cn('rounded-full px-1.5 text-[11px] font-bold', filter === option.value ? 'bg-white/20' : 'bg-muted')}>
                  {option.count}
                </span>
              </button>
            ))}
          </div>
        </div>

        {comments.length === 0 ? (
          <Card className="mt-4">
            <EmptyState
              title="No findings — clean review"
              description="The bot found nothing to flag at the enabled severity levels for this pull request."
            />
          </Card>
        ) : visibleComments.length === 0 ? (
          <Card className="mt-4">
            <EmptyState
              title={`No ${filter} findings`}
              description="Nothing at this severity level. Try another filter to see the rest of the review."
              action={
                <Button variant="secondary" onClick={() => setFilter('all')}>
                  Show all findings
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="mt-4 grid gap-3 xl:grid-cols-2">
            {visibleComments.map((comment) => (
              <CommentCard key={comment.id} comment={comment} anchor />
            ))}
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-extrabold tracking-tight">Diff</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Inline findings appear under the line they annotate
          {filter !== 'all' ? ` (filtered to ${filter})` : ''}.
        </p>
        <div className="mt-4">
          {review.diff ? (
            <Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <DiffViewer diff={review.diff} comments={visibleComments} />
            </Suspense>
          ) : (
            <Card>
              <EmptyState
                title="No diff stored"
                description="This review does not include the raw diff. Open the pull request on GitHub to see the changes."
                action={
                  <a
                    href={review.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:brightness-110"
                  >
                    <ExternalLink className="h-4 w-4" /> View PR on GitHub
                  </a>
                }
              />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
