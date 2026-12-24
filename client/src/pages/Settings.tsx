import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { LlmProvider } from '../lib/types';
import { Button, Card, ErrorState, PageSkeleton } from '../components/ui';

const PROVIDERS: Array<{ value: LlmProvider; label: string; defaultModel: string; hint: string }> = [
  { value: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-2.5-flash', hint: 'Free key from Google AI Studio' },
  { value: 'anthropic', label: 'Anthropic Claude', defaultModel: 'claude-sonnet-4-5', hint: 'Key from console.anthropic.com' },
  { value: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', hint: 'Key from platform.openai.com' },
];

const inputClass =
  'h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50';

export function Settings() {
  const { isDemo, user } = useAuth();
  const scope = user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ['llm-settings', scope],
    queryFn: () => api.getLlmSettings(),
    enabled: !isDemo,
  });

  const [provider, setProvider] = useState<LlmProvider>('gemini');
  const [model, setModel] = useState('gemini-2.5-flash');
  const [apiKey, setApiKey] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settings = settingsQuery.data;
  useEffect(() => {
    if (!settings) return;
    if (settings.provider) setProvider(settings.provider);
    if (settings.model) setModel(settings.model);
  }, [settings]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['llm-settings'] });
  const onError = (e: unknown) => {
    setNotice(null);
    setError(e instanceof Error ? e.message : 'That action failed. Please try again.');
  };

  const saveMutation = useMutation({
    mutationFn: () => api.saveLlmSettings({
      provider, model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    }),
    onSuccess: async () => {
      setApiKey('');
      setError(null);
      setNotice('Saved. Reviews for your repositories now run on your own key.');
      await refresh();
    },
    onError,
  });
  const testMutation = useMutation({
    mutationFn: () => api.testLlmSettings({
      provider, model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    }),
    onSuccess: (r) => {
      setError(null);
      setNotice(`Connection works — ${r.provider} answered with model ${r.model}.`);
    },
    onError,
  });
  const deleteMutation = useMutation({
    mutationFn: () => api.deleteLlmKey(),
    onSuccess: async () => {
      setApiKey('');
      setError(null);
      setNotice('Your key was removed. Reviews fall back to the server key.');
      await refresh();
    },
    onError,
  });

  if (isDemo) {
    return (
      <div className="max-w-2xl space-y-5">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <Card className="p-5">
          <p className="text-sm text-muted-foreground">
            Bring-your-own-key is disabled in demo mode. Sign in with GitHub to add your own
            LLM API key.
          </p>
        </Card>
      </div>
    );
  }
  if (settingsQuery.isLoading) return <PageSkeleton />;
  if (settingsQuery.isError) {
    return <ErrorState message="Could not load your settings." onRetry={() => void settingsQuery.refetch()} />;
  }

  const busy = saveMutation.isPending || testMutation.isPending || deleteMutation.isPending;
  const hint = PROVIDERS.find((p) => p.value === provider)?.hint;

  return (
    <div className="max-w-2xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Bring your own LLM API key — reviews for your repositories run on your key first,
          with the server key only as a fallback.
        </p>
      </div>

      <Card className="space-y-5 p-5">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border text-muted-foreground">
            <KeyRound className="h-5 w-5" />
          </span>
          <div className="text-sm">
            <p className="font-medium text-foreground">
              {settings?.hasKey
                ? `Your key is saved (${settings.keyMasked}) — ${settings.provider} · ${settings.model}`
                : 'No personal key saved yet'}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              {settings?.hasKey
                ? 'Reviews use your key. Paste a new key below to rotate it.'
                : settings?.serverFallbackAvailable
                  ? 'Reviews currently use the shared server key.'
                  : 'No server key either — add yours so reviews can run.'}
            </p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium">Provider</span>
            <select
              className={inputClass}
              value={provider}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.value as LlmProvider;
                setProvider(next);
                setModel(PROVIDERS.find((p) => p.value === next)?.defaultModel ?? '');
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium">Model</span>
            <input
              className={inputClass}
              value={model}
              disabled={busy}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gemini-2.5-flash"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </div>

        <label className="block text-sm">
          <span className="mb-1.5 block font-medium">API key</span>
          <input
            className={inputClass}
            type="password"
            value={apiKey}
            disabled={busy}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={settings?.hasKey ? `Saved ${settings.keyMasked} — paste to replace` : 'Paste your API key'}
            autoComplete="new-password"
            spellCheck={false}
          />
          <span className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5" />
            Stored encrypted (AES-256-GCM), never shown again. {hint}.
          </span>
        </label>

        {notice && (
          <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-400" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <Button onClick={() => saveMutation.mutate()} disabled={busy || !model.trim()}>
            {saveMutation.isPending ? 'Saving…' : 'Save key'}
          </Button>
          <Button variant="secondary" onClick={() => testMutation.mutate()} disabled={busy || !model.trim()}>
            {testMutation.isPending ? 'Testing…' : 'Test connection'}
          </Button>
          {settings?.hasKey && (
            <Button variant="danger" className="ml-auto" onClick={() => deleteMutation.mutate()} disabled={busy}>
              <Trash2 className="h-4 w-4" /> Remove key
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
