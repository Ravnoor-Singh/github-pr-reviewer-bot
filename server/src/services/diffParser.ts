
export interface DiffLine { type: "add" | "del" | "context"; content: string; newLine: number | null; oldLine: number | null; }
export interface DiffHunk { header: string; newStart: number; oldStart?: number; lines: DiffLine[]; raw?: string; }
export interface DiffFile {
  path: string; oldPath: string; isBinary: boolean; isNew?: boolean; isDeleted?: boolean;
  isRenamed?: boolean; additions: number; deletions: number; hunks: DiffHunk[]; raw: string;
}

/** Hard cap: never review more than this many files in one run. */
export const MAX_FILES_PER_REVIEW = 100;
/** Parse cap so a pathological diff can't exhaust memory before filtering. */
const MAX_PARSED_FILES = 1000;

const IGNORED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock)$|\.min\.(js|css)$|\.(map|snap)$|(^|\/)(dist|build|coverage|node_modules|vendor)\//;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isIgnoredPath(path: string, extraGlobs: string[] = []): boolean {
  const normalized = normalizePath(path).slice(0, 1024);
  if (IGNORED.test(normalized)) return true;
  return extraGlobs.some((g) => {
    if (!g || g.length > 200) return false;
    // Collapse repeated ** segments so user globs can't build a
    // backtracking-heavy regex (.*.*.*...) against long paths.
    const glob = normalizePath(g).replace(/(\*\*\/)+/g, "**/");
    const pattern = glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
    return new RegExp(`^${pattern}$`).test(normalized);
  });
}

/**
 * Git C-quotes paths containing special/non-UTF8 bytes: "a/sp ace\303\251".
 * Decode octal escapes back to bytes, then UTF-8 (replacement chars for
 * genuinely invalid sequences — never throws).
 */
export function decodeGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"') || trimmed.length < 2) return trimmed;
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      const octal = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4));
      if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; continue; }
      const esc = inner[i + 1]!;
      bytes.push(esc === "n" ? 10 : esc === "t" ? 9 : esc.charCodeAt(0));
      i++;
    } else {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripPrefix(path: string, prefix: "a/" | "b/"): string {
  const decoded = decodeGitPath(path);
  return decoded.startsWith(prefix) ? decoded.slice(2) : decoded;
}

interface FileBuilder {
  file: DiffFile; rawLines: string[]; headerLines: string[];
}
interface HunkBuilder { hunk: DiffHunk; rawLines: string[]; remainingOld: number; remainingNew: number; }

export function parseUnifiedDiff(diff: string, maxFiles = MAX_PARSED_FILES): DiffFile[] {
  if (!diff) return [];
  const builders: FileBuilder[] = [];
  let current: FileBuilder | null = null;
  let hunk: HunkBuilder | null = null;
  let newLine = 0, oldLine = 0;
  let overflow = false;

  const lines = diff.split("\n");
  if (lines[lines.length - 1] === "") lines.pop(); // trailing newline, not a context line

  const flushHunk = (): void => {
    if (hunk && !hunk.hunk.raw) hunk.hunk.raw = hunk.rawLines.join("\n") + "\n";
    hunk = null;
  };
  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine; // CRLF diffs
    if (line.startsWith("diff --git ")) {
      flushHunk();
      if (builders.length >= maxFiles) { current = null; overflow = true; continue; }
      overflow = false;
      const rest = line.slice("diff --git ".length);
      const sep = rest.lastIndexOf(" b/");
      const oldPath = sep > 0 ? stripPrefix(rest.slice(0, sep), "a/") : "";
      const path = sep > 0 ? stripPrefix(rest.slice(sep + 1), "b/") : "";
      current = {
        file: { path, oldPath, isBinary: false, isNew: false, isDeleted: false,
          isRenamed: false, additions: 0, deletions: 0, hunks: [], raw: "" },
        rawLines: [line], headerLines: [line],
      };
      builders.push(current);
      continue;
    }
    if (!current || overflow) continue;
    current.rawLines.push(line);

    if (!hunk) {
      // File-header lines are only headers OUTSIDE a hunk — inside a hunk a
      // line like "+++ b/x" is added content, not a header.
      if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) {
        current.file.isBinary = true; current.headerLines.push(line); continue;
      }
      if (line.startsWith("new file mode")) { current.file.isNew = true; current.headerLines.push(line); continue; }
      if (line.startsWith("deleted file mode")) { current.file.isDeleted = true; current.headerLines.push(line); continue; }
      if (line.startsWith("rename from ")) {
        current.file.oldPath = decodeGitPath(line.slice(12)); current.file.isRenamed = true;
        current.headerLines.push(line); continue;
      }
      if (line.startsWith("rename to ")) {
        current.file.path = decodeGitPath(line.slice(10)); current.file.isRenamed = true;
        current.headerLines.push(line); continue;
      }
      if (line.startsWith("copy from ")) { current.file.oldPath = decodeGitPath(line.slice(10)); current.headerLines.push(line); continue; }
      if (line.startsWith("copy to ")) { current.file.path = decodeGitPath(line.slice(8)); current.headerLines.push(line); continue; }
      if (line.startsWith("--- ")) {
        const p = line.slice(4);
        if (p === "/dev/null") current.file.isNew = true;
        else current.file.oldPath = stripPrefix(p, "a/");
        current.headerLines.push(line); continue;
      }
      if (line.startsWith("+++ ")) {
        const p = line.slice(4);
        if (p === "/dev/null") { current.file.isDeleted = true; current.file.path = current.file.oldPath; }
        else current.file.path = stripPrefix(p, "b/");
        current.headerLines.push(line); continue;
      }
      const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hm) {
        oldLine = Number(hm[1]); newLine = Number(hm[3]);
        const h: DiffHunk = { header: line, oldStart: oldLine, newStart: newLine, lines: [], raw: "" };
        current.file.hunks.push(h);
        hunk = { hunk: h, rawLines: [line],
          remainingOld: hm[2] === undefined ? 1 : Number(hm[2]),
          remainingNew: hm[4] === undefined ? 1 : Number(hm[4]) };
        continue;
      }
      current.headerLines.push(line);
      continue;
    }

    // Inside a hunk.
    hunk.rawLines.push(line);
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    if (line.startsWith("+")) {
      hunk.hunk.lines.push({ type: "add", content: line.slice(1), newLine, oldLine: null });
      newLine++; current.file.additions++; hunk.remainingNew--;
    } else if (line.startsWith("-")) {
      hunk.hunk.lines.push({ type: "del", content: line.slice(1), newLine: null, oldLine });
      oldLine++; current.file.deletions++; hunk.remainingOld--;
    } else {
      // Context: " text", or a bare empty line some tools emit for blank context.
      hunk.hunk.lines.push({ type: "context",
        content: line.startsWith(" ") ? line.slice(1) : line, newLine, oldLine });
      newLine++; oldLine++; hunk.remainingOld--; hunk.remainingNew--;
    }
    // Declared hunk counts tell us exactly where the hunk ends, so trailing
    // metadata is never miscounted as context lines.
    if (hunk.remainingOld <= 0 && hunk.remainingNew <= 0) {
      hunk.hunk.raw = hunk.rawLines.join("\n") + "\n";
      hunk = null;
    }
  }
  flushHunk();
  for (const b of builders) b.file.raw = b.rawLines.join("\n") + "\n";
  return builders.map((b) => b.file);
}

export function estimateTokens(text: string): number {
  // Byte-based: closer for non-ASCII code/comments than char count.
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

export interface ChunkResult { files: DiffFile[]; skipped: DiffFile[]; chunks: string[]; totalTokens: number; }
export function filterAndChunk(files: DiffFile[], opts: { ignorePaths?: string[]; maxFiles?: number;
  maxTokensPerChunk?: number; maxTotalTokens?: number } = {}): ChunkResult {
  const maxFiles = Math.max(1, Math.min(opts.maxFiles ?? 50, MAX_FILES_PER_REVIEW));
  const perChunk = opts.maxTokensPerChunk ?? 12000;
  const maxTotal = opts.maxTotalTokens ?? 60000;
  const candidates: DiffFile[] = []; const skipped: DiffFile[] = [];
  for (const f of files) {
    if (f.isBinary || !f.path || isIgnoredPath(f.path, opts.ignorePaths ?? []) ||
        candidates.length >= maxFiles) skipped.push(f);
    else candidates.push(f);
  }

  // Split oversized files at hunk boundaries (repeating the file header) so
  // one huge file neither blows the per-chunk budget nor is dropped whole.
  // A single hunk larger than the chunk budget is skipped.
  const pieces: { file: DiffFile; text: string; tokens: number }[] = [];
  for (const f of candidates) {
    if (estimateTokens(f.raw) <= perChunk) {
      pieces.push({ file: f, text: f.raw, tokens: estimateTokens(f.raw) });
      continue;
    }
    const header = f.raw.split("@@")[0] ?? "";
    for (const h of f.hunks) {
      const text = header + (h.raw ?? h.header + "\n");
      const tokens = estimateTokens(text);
      if (tokens <= perChunk) pieces.push({ file: f, text, tokens });
    }
  }

  const chunks: string[] = [];
  const included = new Set<DiffFile>();
  let current = ""; let currentTokens = 0; let total = 0;
  for (const piece of pieces) {
    if (total + piece.tokens > maxTotal) continue;
    if (current && currentTokens + piece.tokens > perChunk) {
      chunks.push(current); current = ""; currentTokens = 0;
    }
    current += piece.text; currentTokens += piece.tokens; total += piece.tokens;
    included.add(piece.file);
  }
  if (current) chunks.push(current);
  for (const f of candidates) if (!included.has(f)) skipped.push(f);
  return { files: candidates.filter((f) => included.has(f)), skipped, chunks, totalTokens: total };
}
