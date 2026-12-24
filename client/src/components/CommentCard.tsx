import { useState } from 'react';
import { Check, Copy, Sparkles } from 'lucide-react';
import type { ReviewComment } from '../lib/types';
import { SeverityBadge } from './ui';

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
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-semibold text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function CommentCard({ comment, anchor = false }: { comment: ReviewComment; anchor?: boolean }) {
  return (
    <article
      id={anchor ? `comment-${comment.id}` : undefined}
      className="scroll-mt-28 rounded-xl border border-border bg-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={comment.severity} />
        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold capitalize text-muted-foreground">
          {comment.category}
        </span>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {comment.filePath}:{comment.line}
        </span>
      </div>
      <h4 className="mt-2.5 text-sm font-bold text-foreground">{comment.title}</h4>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{comment.body}</p>
      {comment.suggestion && (
        <div className="mt-3 overflow-hidden rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06]">
          <div className="flex items-center gap-1.5 border-b border-emerald-500/20 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" /> Suggested fix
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

