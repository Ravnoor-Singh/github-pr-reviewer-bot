import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  FolderGit2,
  GitBranch,
  Link2,
  Lock,
  Globe,
  Search,
  SlidersHorizontal,
  Unlink,
  Webhook,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { cn, timeAgo } from '../lib/format';
import type { Repo, RepoRules } from '../lib/types';
import { RulesModal } from '../components/RulesModal';
import { Button, EmptyState, ErrorState, PageSkeleton, Toggle } from '../components/ui';

type Filter = 'all' | 'connected' | 'disconnected';

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'connected', label: 'Connected' },
  { value: 'disconnected', label: 'Not connected' },
];

export function Repos() {
  const { isDemo, user } = useAuth();
  const scope = user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [rulesRepoId, setRulesRepoId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const reposQuery = useQuery({ queryKey: ['repos', scope], queryFn: () => api.getRepos() });

  // Repo changes also move Overview numbers (connected count, analytics), so
  // both caches are invalidated; the mutation response is written straight
  // into the repos cache first so toggles/rules reflect instantly.
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['repos'] }),
      queryClient.invalidateQueries({ queryKey: ['analytics'] }),
    ]);
  };
  const upsertRepo = (updated: Repo) => {
    queryClient.setQueryData<Repo[]>(['repos', scope], (old) =>
      old?.map((repo) => (repo.id === updated.id ? updated : repo)),
    );
  };
  const onMutationError = (error: unknown) => {
    setActionError(error instanceof Error ? error.message : 'That action failed. Please try again.');
  };

  const connectMutation = useMutation({
    mutationFn: (id: string) => api.connectRepo(id),
    onSuccess: (updated) => {
      upsertRepo(updated);
      return invalidate();
    },
    onError: onMutationError,
  });
  const patchMutation = useMutation({
    mutationFn: ({ id, reviewEnabled }: { id: string; reviewEnabled: boolean }) =>
      api.patchRepo(id, { reviewEnabled }),
    onSuccess: (updated) => {
      upsertRepo(updated);
      return invalidate();
    },
    onError: onMutationError,
  });
  const disconnectMutation = useMutation({
    mutationFn: (id: string) => api.disconnectRepo(id),
    onSuccess: () => {
      setConfirmingId(null);
      return invalidate();
    },
    onError: onMutationError,
  });
  const rulesMutation = useMutation({
    mutationFn: ({ id, rules }: { id: string; rules: RepoRules }) => api.patchRepo(id, { rules }),
    onSuccess: (updated) => {
      upsertRepo(updated);
      setRulesRepoId(null);
      return invalidate();
    },
  });

  const repos = useMemo(() => reposQuery.data ?? [], [reposQuery.data]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return repos.filter((repo) => {
      if (filter === 'connected' && !repo.isConnected) return false;
      if (filter === 'disconnected' && repo.isConnected) return false;
      if (q && !repo.fullName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [repos, search, filter]);

  const rulesRepo: Repo | null = repos.find((r) => r.id === rulesRepoId) ?? null;
  const busyId =
    (connectMutation.isPending && connectMutation.variables) ||
    (patchMutation.isPending && patchMutation.variables?.id) ||
    (disconnectMutation.isPending && disconnectMutation.variables) ||
    null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Repositories</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Connect a repo to install the webhook and start auto-reviewing pull requests.
          </p>
        </div>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {repos.filter((r) => r.isConnected).length} of {repos.length} connected
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search repositories…"
            aria-label="Search repositories"
            className="h-9 w-full rounded-md border border-input bg-card pl-8 pr-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </label>
        <div className="flex divide-x divide-border rounded-md border border-border bg-card" role="tablist" aria-label="Filter repositories">
          {FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                'px-3 py-1.5 text-[13px] font-medium transition first:rounded-l-md last:rounded-r-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                filter === value ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {actionError && (
        <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
          {actionError}
          <button type="button" onClick={() => setActionError(null)} className="ml-3 font-medium underline underline-offset-4">
            Dismiss
          </button>
        </p>
      )}

      {reposQuery.isLoading ? (
        <PageSkeleton />
      ) : reposQuery.isError ? (
        <section className="rounded-lg border border-border bg-card text-card-foreground">
          <ErrorState
            message={reposQuery.error instanceof Error ? reposQuery.error.message : 'Could not load repositories.'}
            onRetry={() => void reposQuery.refetch()}
          />
        </section>
      ) : visible.length === 0 ? (
        <section className="rounded-lg border border-border bg-card text-card-foreground">
          <EmptyState
            title={repos.length === 0 ? 'No repositories found' : 'Nothing matches that search'}
            description={
              repos.length === 0
                ? 'Repositories from your GitHub account will appear here once the API syncs them.'
                : 'Try a different name, or clear the connection filter.'
            }
            action={
              repos.length > 0 ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch('');
                    setFilter('all');
                  }}
                >
                  Clear search & filters
                </Button>
              ) : undefined
            }
          />
        </section>
      ) : (
        <section className="divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
          {visible.map((repo) => {
            const busy = busyId === repo.id;
            const confirming = confirmingId === repo.id;
            return (
              <article key={repo.id} className="px-4 py-3.5">
                <div className="flex items-start gap-2.5">
                  <FolderGit2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <a
                        href={repo.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate font-mono text-sm font-medium text-foreground hover:text-primary"
                      >
                        {repo.fullName}
                      </a>
                      <span className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {repo.isPrivate ? <Lock className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
                        {repo.isPrivate ? 'Private' : 'Public'}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-sm border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        <span className={cn('h-1.5 w-1.5 rounded-full', repo.isConnected ? 'bg-primary' : 'bg-muted-foreground/40')} />
                        {repo.isConnected ? 'Connected' : 'Not connected'}
                      </span>
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="h-3.5 w-3.5" /> {repo.defaultBranch}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Webhook className="h-3.5 w-3.5" /> webhook {repo.webhookStatus}
                        {repo.lastWebhookAt ? ` · ${timeAgo(repo.lastWebhookAt)}` : ''}
                      </span>
                    </p>
                  </div>
                  <a
                    href={repo.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open ${repo.fullName} on GitHub`}
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3">
                  <dl className="flex items-center gap-5">
                    {[
                      { label: 'Reviews', value: repo.stats?.totalReviews ?? 0, tone: 'text-foreground' },
                      { label: 'Critical', value: repo.stats?.criticalCount ?? 0, tone: 'text-red-600 dark:text-red-400' },
                      { label: 'Warnings', value: repo.stats?.warningCount ?? 0, tone: 'text-amber-700 dark:text-amber-400' },
                      { label: 'Suggestions', value: repo.stats?.suggestionCount ?? 0, tone: 'text-primary' },
                    ].map((stat) => (
                      <div key={stat.label} className="flex items-baseline gap-1.5">
                        <dd className={cn('font-mono text-sm font-medium leading-none', stat.tone)}>{stat.value}</dd>
                        <dt className="text-[11px] text-muted-foreground">{stat.label}</dt>
                      </div>
                    ))}
                  </dl>

                  <div className="flex items-center gap-2.5">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium leading-tight">Auto-review</p>
                      <p className="text-[11px] leading-tight text-muted-foreground">
                        {repo.reviewEnabled ? 'New PRs are reviewed automatically' : 'Reviews are paused for this repo'}
                      </p>
                    </div>
                    <Toggle
                      checked={repo.reviewEnabled}
                      disabled={isDemo || busy || !repo.isConnected}
                      label={`Auto-review for ${repo.fullName}`}
                      onChange={(next) => {
                        setActionError(null);
                        patchMutation.mutate({ id: repo.id, reviewEnabled: next });
                      }}
                    />
                  </div>

                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <Button variant="secondary" onClick={() => setRulesRepoId(repo.id)}>
                      <SlidersHorizontal className="h-4 w-4" /> Review rules
                    </Button>
                    {repo.isConnected ? (
                      confirming ? (
                        <>
                          <span className="text-sm text-muted-foreground">Disconnect & remove webhook?</span>
                          <Button
                            variant="danger"
                            disabled={isDemo || busy}
                            onClick={() => disconnectMutation.mutate(repo.id)}
                          >
                            {busy ? 'Disconnecting…' : 'Yes, disconnect'}
                          </Button>
                          <Button variant="ghost" onClick={() => setConfirmingId(null)}>
                            Keep
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="danger"
                          disabled={isDemo || busy}
                          title={isDemo ? 'Disabled in demo mode' : undefined}
                          onClick={() => setConfirmingId(repo.id)}
                        >
                          <Unlink className="h-4 w-4" /> Disconnect
                        </Button>
                      )
                    ) : (
                      <Button
                        disabled={isDemo || busy}
                        title={isDemo ? 'Disabled in demo mode — sign in with GitHub to connect' : undefined}
                        onClick={() => {
                          setActionError(null);
                          connectMutation.mutate(repo.id);
                        }}
                      >
                        <Link2 className="h-4 w-4" /> {busy ? 'Connecting…' : 'Connect repository'}
                      </Button>
                    )}
                    {isDemo && <span className="text-xs text-muted-foreground">Read-only in demo mode</span>}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {rulesRepo && (
        <RulesModal
          repo={rulesRepo}
          isDemo={isDemo}
          saving={rulesMutation.isPending}
          error={rulesMutation.isError ? (rulesMutation.error instanceof Error ? rulesMutation.error.message : 'Saving rules failed.') : null}
          onClose={() => setRulesRepoId(null)}
          onSave={(rules) => rulesMutation.mutate({ id: rulesRepo.id, rules })}
        />
      )}
    </div>
  );
}
