import { useMemo, useState } from 'react';
import { Check, Copy, FileCode2, Sparkles } from 'lucide-react';
import { cn } from '../lib/format';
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

type DiffLineKind = 'add' | 'del' | 'context' | 'hunk';

interface DiffLine {
  kind: DiffLineKind;
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

interface DiffFile {
  path: string;
  lines: DiffLine[];
  additions: number;
  deletions: number;
}

function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const match = / b\/(.+)$/.exec(raw);
      current = { path: match?.[1] ?? 'unknown', lines: [], additions: 0, deletions: 0 };
      files.push(current);
      continue;
    }
    if (!current) {
      current = { path: 'diff', lines: [], additions: 0, deletions: 0 };
      files.push(current);
    }
    if (raw.startsWith('+++ ')) {
      const path = raw.slice(4).trim().replace(/^b\//, '');
      if (path !== '/dev/null') current.path = path;
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('index ') || raw.startsWith('new file') || raw.startsWith('deleted file')) {
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      current.lines.push({ kind: 'hunk', content: raw, oldLine: null, newLine: null });
      continue;
    }
    if (raw.startsWith('+')) {
      current.additions += 1;
      current.lines.push({ kind: 'add', content: raw.slice(1), oldLine: null, newLine });
      newLine += 1;
    } else if (raw.startsWith('-')) {
      current.deletions += 1;
      current.lines.push({ kind: 'del', content: raw.slice(1), oldLine, newLine: null });
      oldLine += 1;
    } else if (raw.startsWith('\\')) {
      continue;
    } else {
      current.lines.push({
        kind: 'context',
        content: raw.startsWith(' ') ? raw.slice(1) : raw,
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
    }
  }
  return files.filter((f) => f.lines.length > 0);
}

const lineStyles: Record<DiffLineKind, string> = {
  add: 'bg-emerald-500/[0.09] text-foreground',
  del: 'bg-red-500/[0.09] text-foreground',
  context: 'text-muted-foreground',
  hunk: 'bg-violet-500/[0.08] font-semibold text-violet-700 dark:text-violet-300',
};

export function DiffViewer({ diff, comments }: { diff: string; comments: ReviewComment[] }) {
  const files = useMemo(() => parseDiff(diff), [diff]);

  const commentsByLocation = useMemo(() => {
    const map = new Map<string, ReviewComment[]>();
    for (const comment of comments) {
      const key = `${comment.filePath}:${comment.line}`;
      const list = map.get(key) ?? [];
      list.push(comment);
      map.set(key, list);
    }
    return map;
  }, [comments]);

  if (files.length === 0) {
    return <p className="px-5 py-10 text-center text-sm text-muted-foreground">No diff was stored for this review.</p>;
  }

  return (
    <div className="space-y-5">
      {files.map((file) => (
        <div key={file.path} className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-4 py-2.5">
            <FileCode2 className="h-4 w-4 text-muted-foreground" />
            <span className="font-mono text-[13px] font-semibold text-foreground">{file.path}</span>
            <span className="ml-auto font-mono text-xs">
              <span className="font-bold text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{' '}
              <span className="font-bold text-red-600 dark:text-red-400">−{file.deletions}</span>
            </span>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[640px] py-1 font-mono text-xs leading-6">
              {file.lines.map((line, index) => {
                const inline =
                  line.newLine !== null ? commentsByLocation.get(`${file.path}:${line.newLine}`) ?? [] : [];
                return (
                  <div key={`${file.path}-${index}`}>
                    <div className={cn('grid grid-cols-[3rem_3rem_1fr]', lineStyles[line.kind])}>
                      <span className="select-none pr-2 text-right text-muted-foreground/60">{line.oldLine ?? ''}</span>
                      <span className="select-none pr-2 text-right text-muted-foreground/60">{line.newLine ?? ''}</span>
                      <span className="whitespace-pre pr-4">
                        <span className="select-none font-bold">
                          {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '− ' : '  '}
                        </span>
                        {line.content || ' '}
                      </span>
                    </div>
                    {inline.map((comment) => (
                      <div key={comment.id} className="border-y border-border bg-background/70 px-4 py-3 font-sans sm:pl-[6.5rem]">
                        <CommentCard comment={comment} />
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
