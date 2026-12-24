import { useMemo } from 'react';
import { FileCode2 } from 'lucide-react';
import { cn } from '../lib/format';
import type { ReviewComment } from '../lib/types';
import { CommentCard } from './CommentCard';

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
