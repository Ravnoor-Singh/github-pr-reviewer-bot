import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, Wrench, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { cn } from '../lib/format';
import type { FixApplyResult, FixPreview, ReviewComment } from '../lib/types';
import { Button } from './ui';

interface AutoFixModalProps {
  reviewId: string;
  comment: ReviewComment;
  onClose: () => void;
  onApplied: (result: FixApplyResult) => void;
}

type Phase = 'loading' | 'preview' | 'applying' | 'applied' | 'error';

function SnippetDiff({ original, fixed }: { original: string; fixed: string }) {
  const removed = original.replace(/\n$/, '').split('\n');
  const added = fixed.replace(/\n$/, '').split('\n');
  return (
    <pre className="overflow-x-auto rounded-md border border-border font-mono text-xs leading-relaxed">
      {removed.map((line, i) => (
        <div key={`-${i}`} className="bg-red-500/[0.07] px-3 text-red-700 dark:text-red-300">
          <span className="select-none opacity-60">- </span>{line || ' '}
        </div>
      ))}
      {added.map((line, i) => (
        <div key={`+${i}`} className="bg-emerald-500/[0.08] px-3 text-emerald-700 dark:text-emerald-300">
          <span className="select-none opacity-60">+ </span>{line || ' '}
        </div>
      ))}
    </pre>
  );
}

/**
 * Preview-first auto-fix: generating a preview writes nothing. The commit
 * only happens when the user clicks "Apply fix & commit" after seeing the
 * exact snippet replacement. A 409 means the PR moved — regenerate.
 */
export function AutoFixModal({ reviewId, comment, onClose, onApplied }: AutoFixModalProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [preview, setPreview] = useState<FixPreview | null>(null);
  const [result, setResult] = useState<FixApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const startedRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Move focus into the dialog on open so keyboard/screen-reader users
  // land on the preview instead of staying on the button behind it.
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const loadPreview = async () => {
    setPhase('loading');
    setError(null);
    setStale(false);
    try {
      setPreview(await api.previewFix(reviewId, comment.id));
      setPhase('preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate a fix preview.');
      setPhase('error');
    }
  };

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phase !== 'applying') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, phase]);

  const apply = async () => {
    if (!preview) return;
    setPhase('applying');
    setError(null);
    try {
      const applied = await api.applyFix(reviewId, comment.id, preview);
      setResult(applied);
      setPhase('applied');
      onApplied(applied);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStale(true);
        setError('The pull request changed since this preview was generated. Regenerate the preview to get a fresh fix.');
      } else {
        setError(err instanceof Error ? err.message : 'Applying the fix failed.');
      }
      setPhase('preview');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Auto-fix for ${comment.title}`}
      onClick={phase === 'applying' ? undefined : onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="my-6 w-full max-w-2xl animate-fade-up rounded-lg border border-border bg-card shadow-lg focus:outline-none"
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
              <Wrench className="h-4 w-4" /> Auto-fix
            </h2>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">{comment.title}</p>
            <p className="truncate font-mono text-[13px] text-muted-foreground">
              {comment.filePath}:{comment.line}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={phase === 'applying'}
            aria-label="Close auto-fix"
            className="ml-auto grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-4">
          {phase === 'loading' && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Generating a fix preview… nothing is committed yet.
            </p>
          )}

          {phase === 'error' && (
            <div className="space-y-3">
              <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/[0.06] px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
              <Button variant="secondary" onClick={() => void loadPreview()}>
                <RefreshCw className="h-4 w-4" /> Try again
              </Button>
            </div>
          )}

          {(phase === 'preview' || phase === 'applying') && preview && (
            <>
              <p className="text-sm leading-relaxed text-muted-foreground">{preview.explanation}</p>
              <SnippetDiff original={preview.originalSnippet} fixed={preview.fixedSnippet} />
              <p className="text-[13px] text-muted-foreground">
                Applying commits this change to the PR branch{' '}
                <span className="font-mono text-foreground">{preview.headRef}</span> and queues a
                re-review. Nothing is committed until you confirm.
              </p>
              {error && (
                <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/[0.06] px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {error}
                </p>
              )}
            </>
          )}

          {phase === 'applied' && result && (
            <div className="space-y-2">
              <p role="status" className="flex items-center gap-2 text-sm font-medium text-foreground">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Fix committed to the PR branch.
              </p>
              <p className="text-sm text-muted-foreground">
                {result.reReviewQueued
                  ? 'A re-review of the new commit is queued — the verdict will update when it finishes.'
                  : 'Re-run the review to verify the fix.'}
              </p>
              <a
                href={result.commitUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-[13px] font-medium text-foreground underline-offset-4 hover:underline"
              >
                {result.fixCommitSha.slice(0, 7)} <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3.5">
          {phase === 'applied' ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose} disabled={phase === 'applying'}>
                Cancel
              </Button>
              {(phase === 'preview' || phase === 'applying') && preview && (
                stale ? (
                  <Button onClick={() => void loadPreview()}>
                    <RefreshCw className="h-4 w-4" /> Regenerate preview
                  </Button>
                ) : (
                  <Button onClick={() => void apply()} disabled={phase === 'applying'}>
                    {phase === 'applying'
                      ? <><Loader2 className={cn('h-4 w-4 animate-spin')} /> Committing…</>
                      : 'Apply fix & commit'}
                  </Button>
                )
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
