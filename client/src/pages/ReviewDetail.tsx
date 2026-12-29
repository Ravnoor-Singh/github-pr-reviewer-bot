import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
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
import { Button, EmptyState, ErrorState, PageSkeleton, RiskBadge, Skeleton, StatusBadge, severityStyles } from '../components/ui';

type SeverityFilter = Severity | 'all';

export function ReviewDetail() {
  const { id = '' } = useParams<{ id: string }>();
  const { isDemo, user } = useAuth();
  const scope = user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<SeverityFilter>('all');
  const [changelogCopied, setChangelogCopied] = useState(false);
  const [rerunMessage, setRerunMessage] = useState<string | null>(null);
  const [awaitingRerun, setAwaitingRerun] = useState(false);
  const navigate = useNavigate();
  const rerunStartedAt = useRef(0);

  const reviewQuery = useQuery({
    queryKey: ['review', scope, id],
    queryFn: () => api.getReview(id),
    enabled: id.length > 0,
  });

  const rerunMutation = useMutation({
    mutationFn: () => api.rerunReview(id),
    onSuccess: () => {
      // A re-run creates a NEW review record (new id); invalidating this
      // page's query can never show it. Poll the list below and navigate
      // to the new verdict when it lands.
      rerunStartedAt.current = Date.now();
      setAwaitingRerun(true);
      setRerunMessage('Re-run queued — waiting for the new verdict…');
      void queryClient.invalidateQueries({ queryKey: ['reviews'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (error) => {
      setRerunMessage(error instanceof Error ? error.message : 'Re-run failed. Please try again.');
    },
  });

  const review = reviewQuery.data;

  // While a re-run is in flight, poll recent reviews for the new record
  // (same repo/PR/commit, different id, created after this one).
  const rerunPollQuery = useQuery({
    queryKey: ['reviews', scope, 'rerun-poll', id],
    queryFn: () => api.getReviews(),
    enabled: awaitingRerun && !!review,
    refetchInterval: 4000,
  });

  useEffect(() => {
    if (!awaitingRerun || !review || !rerunPollQuery.data) return;
    const next = rerunPollQuery.data
      .filter(
        (r) =>
          r.id !== review.id &&
          r.repositoryId === review.repositoryId &&
          r.prNumber === review.prNumber &&
          r.headSha === review.headSha &&
          new Date(r.createdAt).getTime() > new Date(review.createdAt).getTime(),
      )
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
    if (next && (next.status === 'completed' || next.status === 'failed')) {
      setAwaitingRerun(false);
      setRerunMessage(null);
      void queryClient.invalidateQueries({ queryKey: ['reviews'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      navigate(`/app/reviews/${next.id}`, { replace: true });
    }
  }, [awaitingRerun, review, rerunPollQuery.data, navigate, queryClient]);

  // Give up polling after 5 minutes instead of a banner stuck forever
  // (cold starts / dead workers); the verdict still lands in Overview.
  useEffect(() => {
    if (!awaitingRerun) return;
    const timer = window.setTimeout(
      () => {
        setAwaitingRerun(false);
        setRerunMessage(
          'Re-run is taking longer than usual — it will appear in Recent reviews on the Overview when it finishes.',
        );
      },
      Math.max(0, rerunStartedAt.current + 5 * 60 * 1000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [awaitingRerun]);

  // Navigating to a different review clears any stale re-run banner.
  useEffect(() => {
    setRerunMessage(null);
    setAwaitingRerun(false);
  }, [id]);
  const comments = useMemo(() => review?.comments ?? [], [review]);
  const visibleComments = useMemo(
    () => (filter === 'all' ? comments : comments.filter((c) => c.severity === filter)),
    [comments, filter],
  );

  if (reviewQuery.isLoading) return <PageSkeleton />;

  if (reviewQuery.isError || !review) {
    return (
      <div className="space-y-5">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to overview
        </Link>
        <section className="rounded-lg border border-border bg-card text-card-foreground">
          <ErrorState
            message={
              reviewQuery.error instanceof Error ? reviewQuery.error.message : 'That review could not be loaded.'
            }
            onRetry={() => void reviewQuery.refetch()}
          />
        </section>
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
      <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back to overview
      </Link>

      <div className="flex flex-wrap items-start gap-4 border-b border-border pb-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold leading-tight tracking-tight">{review.prTitle}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span className="font-mono text-[13px] font-medium text-foreground">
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
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={review.status} />
            <RiskBadge score={review.riskScore} />
            {filterOptions.slice(1).map((option) => (
              <span
                key={option.value}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 font-mono text-[11px]',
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
            className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm font-medium transition hover:bg-muted"
          >
            <ExternalLink className="h-4 w-4" /> View PR
          </a>
          <Button
            disabled={isDemo || rerunMutation.isPending || awaitingRerun}
            title={isDemo ? 'Disabled in demo mode — sign in with GitHub to re-run' : undefined}
            onClick={() => {
              setRerunMessage(null);
              rerunMutation.mutate();
            }}
          >
            <RefreshCw className={cn('h-4 w-4', (rerunMutation.isPending || awaitingRerun) && 'animate-spin')} />
            {rerunMutation.isPending ? 'Queueing…' : awaitingRerun ? 'Re-running…' : 'Re-run review'}
          </Button>
        </div>
      </div>

      {rerunMessage && (
        <p role="status" className="rounded-md border border-border bg-card px-3.5 py-2.5 text-sm">
          {rerunMessage}
        </p>
      )}

      <section className="grid rounded-lg border border-border bg-card text-card-foreground lg:grid-cols-3">
        <div className="p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold tracking-tight">Review summary</h2>
          <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
            {review.summary ?? 'No summary was generated for this review.'}
          </p>
          <div className="mt-5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Risk score</span>
              <span className="font-mono text-[11px]">{Math.round(review.riskScore)} / 100</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-sm bg-muted" role="meter" aria-valuenow={Math.round(review.riskScore)} aria-valuemin={0} aria-valuemax={100} aria-label="Risk score">
              <div
                className={cn(
                  'h-full transition-all',
                  review.riskScore >= 70 ? 'bg-red-500' : review.riskScore >= 40 ? 'bg-amber-500' : 'bg-primary',
                )}
                style={{ width: `${Math.min(100, Math.max(0, review.riskScore))}%` }}
              />
            </div>
          </div>
        </div>

        <div className="border-t border-border p-5 lg:border-l lg:border-t-0">
          <h2 className="text-sm font-semibold tracking-tight">Run details</h2>
          <dl className="mt-2 divide-y divide-border">
            {meta.map((item) => (
              <div key={item.label} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd className="text-right font-mono text-[13px]">{item.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 border-t border-border pt-3 text-[13px] text-muted-foreground">
            {cacheRate}% of this review was served from cache.
            <span className="ml-2 font-mono text-[11px]">{formatDuration(review.durationMs)}</span>
          </p>
        </div>
      </section>

      {review.changelog && (
        <section className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
            <h2 className="text-sm font-semibold tracking-tight">Changelog draft</h2>
            <span className="text-[13px] text-muted-foreground">Generated from this diff — paste into your release notes.</span>
            <Button variant="secondary" className="ml-auto" onClick={() => void copyChangelog()}>
              {changelogCopied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
              {changelogCopied ? 'Copied!' : 'Copy changelog'}
            </Button>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap bg-muted/40 px-4 py-3.5 font-mono text-[13px] leading-relaxed text-muted-foreground">
            {review.changelog}
          </pre>
        </section>
      )}

      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex items-baseline gap-2 text-base font-semibold tracking-tight">
            Findings
            <span className="font-mono text-[11px] font-normal text-muted-foreground">
              {visibleComments.length} of {comments.length}
            </span>
          </h2>
          <div className="ml-auto flex divide-x divide-border rounded-md border border-border bg-card" role="tablist" aria-label="Filter findings by severity">
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filter === option.value}
                onClick={() => setFilter(option.value)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[13px] font-medium transition first:rounded-l-md last:rounded-r-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  filter === option.value
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {option.value !== 'all' && (
                  <span className={cn('h-1.5 w-1.5 rounded-full', severityStyles[option.value].dot)} />
                )}
                {option.label}
                <span className="font-mono text-[11px] opacity-70">{option.count}</span>
              </button>
            ))}
          </div>
        </div>

        {comments.length === 0 ? (
          <section className="mt-3 rounded-lg border border-border bg-card text-card-foreground">
            <EmptyState
              title="No findings — clean review"
              description="The bot found nothing to flag at the enabled severity levels for this pull request."
            />
          </section>
        ) : visibleComments.length === 0 ? (
          <section className="mt-3 rounded-lg border border-border bg-card text-card-foreground">
            <EmptyState
              title={`No ${filter} findings`}
              description="Nothing at this severity level. Try another filter to see the rest of the review."
              action={
                <Button variant="secondary" onClick={() => setFilter('all')}>
                  Show all findings
                </Button>
              }
            />
          </section>
        ) : (
          <section className="mt-3 divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
            {visibleComments.map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                anchor
                reviewId={review.id}
                isDemo={isDemo}
                repoFullName={review.repoFullName}
                onFixApplied={() => {
                  void queryClient.invalidateQueries({ queryKey: ['reviews'] });
                  void queryClient.invalidateQueries({ queryKey: ['analytics'] });
                }}
              />
            ))}
          </section>
        )}
      </div>

      <div>
        <h2 className="text-base font-semibold tracking-tight">Diff</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Inline findings appear under the line they annotate
          {filter !== 'all' ? ` (filtered to ${filter})` : ''}.
        </p>
        <div className="mt-3">
          {review.diff ? (
            <Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <DiffViewer diff={review.diff} comments={visibleComments} />
            </Suspense>
          ) : (
            <section className="rounded-lg border border-border bg-card text-card-foreground">
              <EmptyState
                title="No diff stored"
                description="This review does not include the raw diff. Open the pull request on GitHub to see the changes."
                action={
                  <a
                    href={review.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90"
                  >
                    <ExternalLink className="h-4 w-4" /> View PR on GitHub
                  </a>
                }
              />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
