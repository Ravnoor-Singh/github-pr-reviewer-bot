import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { FlaskConical, X } from 'lucide-react';
import { cn } from '../lib/format';
import type { Repo, RepoRules, Severity } from '../lib/types';
import { Button, Toggle, severityStyles } from './ui';

const ALL_SEVERITIES: Severity[] = ['critical', 'warning', 'suggestion'];

interface RulesModalProps {
  repo: Repo;
  isDemo: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (rules: RepoRules) => void;
}

export function RulesModal({ repo, isDemo, saving, error, onClose, onSave }: RulesModalProps) {
  const rules = repo.rules ?? { autoReview: true, postSummaryComment: true, postInlineComments: true, enabledSeverities: ALL_SEVERITIES, ignorePaths: [], maxFilesPerReview: 50, customInstructions: '', fallbackRules: [] };
  const [autoReview, setAutoReview] = useState(rules.autoReview);
  const [postSummaryComment, setPostSummaryComment] = useState(rules.postSummaryComment);
  const [postInlineComments, setPostInlineComments] = useState(rules.postInlineComments);
  const [severities, setSeverities] = useState<Severity[]>(rules.enabledSeverities);
  const [ignorePaths, setIgnorePaths] = useState((rules.ignorePaths ?? []).join('\n'));
  const [maxFiles, setMaxFiles] = useState(String(rules.maxFilesPerReview));
  const [customInstructions, setCustomInstructions] = useState(rules.customInstructions ?? '');
  const [fallbackRules, setFallbackRules] = useState((Array.isArray(rules.fallbackRules) ? rules.fallbackRules : []).join('\n'));
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleSeverity = (severity: Severity) => {
    setSeverities((prev) =>
      prev.includes(severity) ? prev.filter((s) => s !== severity) : [...prev, severity],
    );
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const max = Number(maxFiles);
    if (!Number.isInteger(max) || max < 1 || max > 200) {
      setFormError('Max files per review must be a whole number between 1 and 200.');
      return;
    }
    if (severities.length === 0) {
      setFormError('Enable at least one severity level.');
      return;
    }
    const lines = (value: string) => value.split('\n').map((l) => l.trim()).filter(Boolean);
    onSave({
      autoReview,
      postSummaryComment,
      postInlineComments,
      enabledSeverities: ALL_SEVERITIES.filter((s) => severities.includes(s)),
      ignorePaths: lines(ignorePaths),
      maxFilesPerReview: max,
      customInstructions: customInstructions.trim(),
      fallbackRules: lines(fallbackRules),
    });
  };

  const inputClass =
    'w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60';
  const labelClass = 'block text-sm font-medium text-foreground';

  const toggleRows: Array<{ label: string; hint: string; value: boolean; set: (v: boolean) => void }> = [
    { label: 'Auto-review new PRs', hint: 'Run a review as soon as a pull request opens or updates.', value: autoReview, set: setAutoReview },
    { label: 'Post summary comment', hint: 'One top-level comment with the verdict, risk score, and changelog draft.', value: postSummaryComment, set: setPostSummaryComment },
    { label: 'Post inline comments', hint: 'Annotate individual lines with findings and suggested fixes.', value: postInlineComments, set: setPostInlineComments },
  ];

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Review rules for ${repo.fullName}`}
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="my-6 w-full max-w-2xl animate-fade-up rounded-lg border border-border bg-card shadow-lg"
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight text-foreground">Review rules</h2>
            <p className="truncate font-mono text-[13px] text-muted-foreground">{repo.fullName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rules editor"
            className="ml-auto grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[65vh] space-y-5 overflow-y-auto px-5 py-4">
          {isDemo && (
            <p className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-800 dark:text-amber-300">
              <FlaskConical className="h-4 w-4 shrink-0" />
              Demo mode — rules are read-only. Sign in with GitHub to edit.
            </p>
          )}

          <div className="divide-y divide-border rounded-md border border-border">
            {toggleRows.map((row) => (
              <div key={row.label} className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">{row.label}</p>
                  <p className="text-[13px] text-muted-foreground">{row.hint}</p>
                </div>
                <Toggle checked={row.value} onChange={row.set} disabled={isDemo} label={row.label} />
              </div>
            ))}
          </div>

          <fieldset>
            <legend className={labelClass}>Enabled severities</legend>
            <p className="mt-0.5 text-[13px] text-muted-foreground">Findings below these levels are dropped before posting.</p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {ALL_SEVERITIES.map((severity) => {
                const active = severities.includes(severity);
                return (
                  <button
                    key={severity}
                    type="button"
                    disabled={isDemo}
                    aria-pressed={active}
                    onClick={() => toggleSeverity(severity)}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
                      active ? severityStyles[severity].badge : 'border-border bg-background text-muted-foreground',
                    )}
                  >
                    <span className={cn('h-1.5 w-1.5 rounded-full', active ? severityStyles[severity].dot : 'bg-muted-foreground/40')} />
                    {severityStyles[severity].label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="rules-ignore" className={labelClass}>Ignore paths</label>
              <p className="mt-0.5 text-[13px] text-muted-foreground">One glob per line.</p>
              <textarea
                id="rules-ignore"
                rows={4}
                disabled={isDemo}
                value={ignorePaths}
                onChange={(e) => setIgnorePaths(e.target.value)}
                placeholder={'dist/**\n**/*.snap'}
                className={cn(inputClass, 'mt-2 font-mono text-[13px]')}
              />
            </div>
            <div>
              <label htmlFor="rules-max-files" className={labelClass}>Max files per review</label>
              <p className="mt-0.5 text-[13px] text-muted-foreground">Larger PRs are truncated with a note.</p>
              <input
                id="rules-max-files"
                type="number"
                min={1}
                max={200}
                disabled={isDemo}
                value={maxFiles}
                onChange={(e) => setMaxFiles(e.target.value)}
                className={cn(inputClass, 'mt-2 font-mono text-[13px]')}
              />
              <label htmlFor="rules-fallback" className={cn(labelClass, 'mt-5')}>Fallback rules</label>
              <p className="mt-0.5 text-[13px] text-muted-foreground">Applied when the AI provider is unavailable. One per line.</p>
              <textarea
                id="rules-fallback"
                rows={2}
                disabled={isDemo}
                value={fallbackRules}
                onChange={(e) => setFallbackRules(e.target.value)}
                className={cn(inputClass, 'mt-2 text-[13px]')}
              />
            </div>
          </div>

          <div>
            <label htmlFor="rules-instructions" className={labelClass}>Custom instructions</label>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              Repo-specific guidance injected into every review prompt.
            </p>
            <textarea
              id="rules-instructions"
              rows={3}
              disabled={isDemo}
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
              placeholder="e.g. Flag anything touching payments or PII with extra scrutiny."
              className={cn(inputClass, 'mt-2')}
            />
          </div>

          {(formError || error) && (
            <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
              {formError ?? error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={isDemo || saving} title={isDemo ? 'Disabled in demo mode' : undefined}>
            {saving ? 'Saving…' : 'Save rules'}
          </Button>
        </div>
      </form>
    </div>
  );
}
