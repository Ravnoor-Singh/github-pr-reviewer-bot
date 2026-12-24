
export interface DiffLine { type: "add" | "del" | "context"; content: string; newLine: number | null; oldLine: number | null; }
export interface DiffHunk { header: string; newStart: number; lines: DiffLine[]; }
export interface DiffFile { path: string; oldPath: string; isBinary: boolean; additions: number; deletions: number; hunks: DiffHunk[]; raw: string; }

const IGNORED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock)$|\.min\.(js|css)$|\.(map|snap)$|(^|\/)(dist|build|coverage|node_modules|vendor)\//;
export function isIgnoredPath(path: string, extraGlobs: string[] = []): boolean {
  if (IGNORED.test(path)) return true;
  return extraGlobs.some((g) => {
    const rx = new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*") + "$");
    return rx.test(path);
  });
}

export function parseUnifiedDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let newLine = 0, oldLine = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/diff --git a\/(.*) b\/(.*)/);
      current = { path: m?.[2] ?? "", oldPath: m?.[1] ?? "", isBinary: false, additions: 0, deletions: 0, hunks: [], raw: line + "\n" };
      files.push(current); hunk = null; continue;
    }
    if (!current) continue;
    current.raw += line + "\n";
    if (line.startsWith("Binary files")) { current.isBinary = true; continue; }
    if (line.startsWith("+++ b/")) { current.path = line.slice(6); continue; }
    if (line.startsWith("--- a/")) { current.oldPath = line.slice(6); continue; }
    const hm = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hm) {
      oldLine = Number(hm[1]); newLine = Number(hm[2]);
      hunk = { header: line, newStart: newLine, lines: [] };
      current.hunks.push(hunk); continue;
    }
    if (!hunk) continue;
    if (line.startsWith("+")) { hunk.lines.push({ type: "add", content: line.slice(1), newLine, oldLine: null }); newLine++; current.additions++; }
    else if (line.startsWith("-")) { hunk.lines.push({ type: "del", content: line.slice(1), newLine: null, oldLine }); oldLine++; current.deletions++; }
    else if (line.startsWith("\\")) { /* no newline marker */ }
    else { hunk.lines.push({ type: "context", content: line.slice(1), newLine, oldLine }); newLine++; oldLine++; }
  }
  return files;
}

export function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }

export interface ChunkResult { files: DiffFile[]; skipped: DiffFile[]; chunks: string[]; totalTokens: number; }
export function filterAndChunk(files: DiffFile[], opts: { ignorePaths?: string[]; maxFiles?: number;
  maxTokensPerChunk?: number; maxTotalTokens?: number } = {}): ChunkResult {
  const maxFiles = opts.maxFiles ?? 50;
  const perChunk = opts.maxTokensPerChunk ?? 12000;
  const maxTotal = opts.maxTotalTokens ?? 60000;
  const kept: DiffFile[] = []; const skipped: DiffFile[] = [];
  for (const f of files) {
    if (f.isBinary || isIgnoredPath(f.path, opts.ignorePaths ?? []) || kept.length >= maxFiles) skipped.push(f);
    else kept.push(f);
  }
  const chunks: string[] = []; let current = ""; let total = 0;
  for (const f of kept) {
    const t = estimateTokens(f.raw);
    if (total + t > maxTotal) { skipped.push(f); continue; }
    if (current && estimateTokens(current) + t > perChunk) { chunks.push(current); current = ""; }
    current += f.raw; total += t;
  }
  if (current) chunks.push(current);
  return { files: kept.filter((f) => !skipped.includes(f)), skipped, chunks, totalTokens: total };
}
