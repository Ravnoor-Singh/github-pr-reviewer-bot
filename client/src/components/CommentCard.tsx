import { useState } from 'react';
import { Check, CheckCircle2, Copy, ExternalLink, Wrench } from 'lucide-react';
import type { FixApplyResult, ReviewComment } from '../lib/types';
import { SeverityBadge } from './ui';
import { AutoFixModal } from './AutoFixModal';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (ok) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }
        });
      }}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {copied ? <Check className="h-3 w-3 text-primary" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

interface CommentCardProps {
  comment: ReviewComment;
  anchor?: boolean;
  /** Enables the Auto-fix button on critical findings (review detail page). */
  reviewId?: string;
  isDemo?: boolean;
  repoFullName?: string;
  onFixApplied?: (result: FixApplyResult) => void;
}

export function CommentCard({ comment, anchor = false, reviewId, isDemo = false, repoFullName, onFixApplied }: CommentCardProps) {
  const [fixOpen, setFixOpen] = useState(false);
  const [applied, setApplied] = useState<FixApplyResult | null>(null);
  const fixCommitSha = applied?.fixCommitSha ?? comment.fixCommitSha ?? null;
  const isFixed = applied !== null || comment.fixStatus === 'applied';
  const commitUrl = applied?.commitUrl
    ?? (fixCommitSha && repoFullName ? `https://github.com/${repoFullName}/commit/${fixCommitSha}` : null);
  const showAutoFix = comment.severity === 'critical' && !isFixed && reviewId !== undefined;
  return (
    <article id={anchor ? `comment-${comment.id}` : undefined} className="scroll-mt-28 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <SeverityBadge severity={comment.severity} />
        <span className="rounded-sm border border-border px-1.5 py-0.5 font-mono text-[11px] capitalize text-muted-foreground">
          {comment.category}
        </span>
        {isFixed && (
          <span className="inline-flex items-center gap-1 rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-3 w-3" /> Fixed
            {commitUrl && fixCommitSha && (
              <a href={commitUrl} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
                aria-label={`View auto-fix commit ${fixCommitSha.slice(0, 7)}`}>
                {fixCommitSha.slice(0, 7)} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </span>
        )}
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {comment.filePath}:{comment.line}
        </span>
      </div>
      <h4 className="mt-2 text-sm font-medium text-foreground">{comment.title}</h4>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{comment.body}</p>
      {showAutoFix && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isDemo}
            title={isDemo ? 'Disabled in demo mode — sign in with GitHub to auto-fix' : undefined}
            onClick={() => setFixOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-[13px] font-medium text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Wrench className="h-3.5 w-3.5" /> Auto-fix
          </button>
          <span className="text-[13px] text-muted-foreground">
            {isDemo
              ? 'Sign in with GitHub to auto-fix critical findings.'
              : 'Preview the fix first — nothing is committed without your confirmation.'}
          </span>
        </div>
      )}
      {fixOpen && reviewId && (
        <AutoFixModal
          reviewId={reviewId}
          comment={comment}
          onClose={() => setFixOpen(false)}
          onApplied={(result) => {
            setApplied(result);
            onFixApplied?.(result);
          }}
        />
      )}
      {comment.suggestion && (
        <div className="mt-3 overflow-hidden rounded-md border border-primary/30">
          <div className="flex items-center gap-1.5 border-b border-primary/20 bg-primary/[0.05] px-3 py-1.5 text-[11px] font-medium text-primary">
            Suggested fix
            <span className="ml-auto">
              <CopyButton text={comment.suggestion} label={`Copy suggested fix for ${comment.title}`} />
            </span>
          </div>
          <pre className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
            {comment.suggestion}
          </pre>
        </div>
      )}
    </article>
  );
}
