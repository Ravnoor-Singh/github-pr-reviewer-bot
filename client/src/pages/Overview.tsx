import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Coins,
  FolderGit2,
  GitPullRequest,
  Lightbulb,
  Timer,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatDuration, formatNumber, formatPercent, timeAgo } from '../lib/format';
import type { Review } from '../lib/types';
import { Card, EmptyState, ErrorState, PageSkeleton, RiskBadge, StatusBadge } from '../components/ui';

interface StatDef {
  label: string;
  value: string;
  hint: string;
  icon: LucideIcon;
  tone: string;
}

const tooltipStyle = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 12,
  color: 'hsl(var(--foreground))',
  fontSize: 12,
} as const;

function CountChip({ value, tone, label }: { value: number; tone: string; label: string }) {
  return (
    <span title={`${value} ${label}`} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold', tone)}>
      {value} {label}
    </span>
  );
}

export function ReviewRow({ review }: { review: Review }) {
  return (
    <Link
      to={`/app/reviews/${review.id}`}
      className="group flex items-start gap-3.5 px-5 py-4 transition hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary dark:text-violet-300">
        <GitPullRequest className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="truncate text-sm font-bold text-foreground group-hover:text-primary dark:group-hover:text-violet-300">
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
  const analyticsQuery = useQuery({ queryKey: ['analytics'], queryFn: () => api.getAnalytics() });
  const reviewsQuery = useQuery({ queryKey: ['reviews'], queryFn: () => api.getReviews() });
  const reposQuery = useQuery({ queryKey: ['repos'], queryFn: () => api.getRepos() });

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
    { label: 'Total reviews', value: formatNumber(analytics.totalReviews), hint: `${connectedRepos.length} connected repos`, icon: GitPullRequest, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-400' },
    { label: 'Critical findings', value: formatNumber(analytics.criticalCount), hint: 'Security & correctness blockers', icon: AlertOctagon, tone: 'bg-red-500/10 text-red-600 dark:text-red-400' },
    { label: 'Warnings', value: formatNumber(analytics.warningCount), hint: 'Should fix before merge', icon: AlertTriangle, tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
    { label: 'Suggestions', value: formatNumber(analytics.suggestionCount), hint: 'Polish & maintainability', icon: Lightbulb, tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-400' },
    { label: 'Cache hit rate', value: formatPercent(analytics.cacheHitRate), hint: 'Unchanged code reused', icon: Zap, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
    { label: 'Tokens saved', value: formatNumber(analytics.tokensSaved), hint: 'Via diff-level caching', icon: Coins, tone: 'bg-fuchsia-500/10 text-fuchsia-600 dark:text-fuchsia-400' },
    { label: 'Avg review time', value: formatDuration(analytics.avgLatencyMs), hint: 'Webhook to posted review', icon: Timer, tone: 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-400' },
    { label: 'Repositories', value: `${connectedRepos.length}/${reposQuery.data.length}`, hint: 'Connected & reviewing', icon: FolderGit2, tone: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400' },
  ];

  const severityData = [
    { name: 'Critical', value: analytics.criticalCount, color: '#ef4444' },
    { name: 'Warning', value: analytics.warningCount, color: '#f59e0b' },
    { name: 'Suggestion', value: analytics.suggestionCount, color: '#0ea5e9' },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Overview</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review volume, findings by severity, and what the cache is saving you.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {stats.map(({ label, value, hint, icon: Icon, tone }) => (
          <Card key={label} className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
              <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-lg', tone)}>
                <Icon className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-2xl font-extrabold tracking-tight sm:text-3xl">{value}</p>
            <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{hint}</p>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-base font-bold">Findings trend</h2>
            <span className="text-[13px] text-muted-foreground">Stacked by severity, per day</span>
          </div>
          {analytics.trend.length === 0 ? (
            <EmptyState title="No trend data yet" description="Once reviews run, daily findings by severity will chart here." />
          ) : (
            <div className="mt-4 h-72">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analytics.trend} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area type="monotone" dataKey="critical" name="Critical" stackId="1" stroke="#ef4444" fill="#ef4444" fillOpacity={0.55} />
                  <Area type="monotone" dataKey="warning" name="Warning" stackId="1" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.5} />
                  <Area type="monotone" dataKey="suggestion" name="Suggestion" stackId="1" stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.45} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-bold">Severity mix</h2>
          <p className="text-[13px] text-muted-foreground">All-time findings across connected repos</p>
          <div className="mt-2 h-56">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Tooltip contentStyle={tooltipStyle} />
                <Pie data={severityData} dataKey="value" nameKey="name" innerRadius={58} outerRadius={84} paddingAngle={3} strokeWidth={0}>
                  {severityData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-1 space-y-1.5 text-sm">
            {severityData.map((entry) => (
              <p key={entry.name} className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
                <span className="text-muted-foreground">{entry.name}</span>
                <span className="ml-auto font-bold">{formatNumber(entry.value)}</span>
              </p>
            ))}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <div className="flex items-center gap-2 border-b border-border px-5 py-4">
            <h2 className="text-base font-bold">Recent reviews</h2>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">{reviews.length}</span>
          </div>
          {reviews.length === 0 ? (
            <EmptyState
              title="No reviews yet"
              description="Connect a repository and open a pull request — the first review will land here."
              action={
                <Link to="/app/repos" className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:brightness-110">
                  Connect a repository <ArrowRight className="h-4 w-4" />
                </Link>
              }
            />
          ) : (
            <div className="divide-y divide-border">
              {reviews.slice(0, 6).map((review) => (
                <ReviewRow key={review.id} review={review} />
              ))}
            </div>
          )}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-border px-5 py-4">
            <h2 className="text-base font-bold">Repositories</h2>
            <Link to="/app/repos" className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline dark:text-violet-300">
              Manage <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {reposQuery.data.length === 0 ? (
            <EmptyState title="No repositories" description="Repositories from your GitHub account will appear here." />
          ) : (
            <ul className="divide-y divide-border">
              {reposQuery.data.map((repo) => (
                <li key={repo.id} className="px-5 py-3.5">
                  <p className="flex items-center gap-2 text-sm font-bold">
                    <FolderGit2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-[13px]">{repo.fullName}</span>
                    <span
                      className={cn(
                        'ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold',
                        repo.isConnected
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {repo.isConnected ? 'Connected' : 'Not connected'}
                    </span>
                  </p>
                  <p className="mt-1 text-[13px] text-muted-foreground">
                    {repo.stats.totalReviews} reviews · webhook {repo.webhookStatus} · last {timeAgo(repo.lastWebhookAt)}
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
