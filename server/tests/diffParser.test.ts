import { describe, it, expect } from "vitest";
import {
  parseUnifiedDiff,
  filterAndChunk,
  isIgnoredPath,
  estimateTokens,
  type DiffFile,
} from "../src/services/diffParser";

function fileDiff(path: string, addedLines: string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,1 +1,${addedLines.length + 1} @@`,
    " const keep = true;",
    ...addedLines.map((l) => `+${l}`),
  ].join("\n");
}

describe("parseUnifiedDiff", () => {
  it("returns [] for an empty diff", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
  });

  it("returns [] when there is no diff header", () => {
    expect(parseUnifiedDiff("just some text\n+not a diff\n")).toEqual([]);
  });

  it("tracks add/del/context lines with exact old/new line numbers", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +20,4 @@ function f() {",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " return a;",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.path).toBe("src/a.ts");
    expect(file!.oldPath).toBe("src/a.ts");
    expect(file!.additions).toBe(2);
    expect(file!.deletions).toBe(1);
    expect(file!.hunks).toHaveLength(1);
    expect(file!.hunks[0]!.newStart).toBe(20);
    expect(file!.hunks[0]!.lines).toEqual([
      { type: "context", content: "const a = 1;", newLine: 20, oldLine: 10 },
      { type: "del", content: "const b = 2;", newLine: null, oldLine: 11 },
      { type: "add", content: "const b = 3;", newLine: 21, oldLine: null },
      { type: "add", content: "const c = 4;", newLine: 22, oldLine: null },
      { type: "context", content: "return a;", newLine: 23, oldLine: 12 },
    ]);
  });

  it("resets line numbers at each hunk", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,2 @@",
      " one",
      "+two",
      "@@ -50,1 +60,2 @@",
      " fifty",
      "+sixty-one",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.hunks).toHaveLength(2);
    expect(file!.hunks[1]!.lines[1]).toMatchObject({ type: "add", newLine: 61 });
  });

  it("parses multiple files in one diff", () => {
    const files = parseUnifiedDiff(`${fileDiff("src/a.ts", ["const a = 1;"])}\n${fileDiff("src/b.ts", ["const b = 2;", "const c = 3;"])}`);
    expect(files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(files[1]!.additions).toBe(2);
  });

  it("marks binary files and gives them no hunks", () => {
    const diff = [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "index 1234567..89abcde 100644",
      "Binary files a/assets/logo.png and b/assets/logo.png differ",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.isBinary).toBe(true);
    expect(file!.path).toBe("assets/logo.png");
    expect(file!.hunks).toEqual([]);
    expect(file!.additions).toBe(0);
  });

  it("keeps old and new paths for a renamed file", () => {
    const diff = [
      "diff --git a/src/oldName.ts b/src/newName.ts",
      "similarity index 90%",
      "rename from src/oldName.ts",
      "rename to src/newName.ts",
      "--- a/src/oldName.ts",
      "+++ b/src/newName.ts",
      "@@ -1,2 +1,2 @@",
      " export const x = 1;",
      "-export const y = 2;",
      "+export const y = 3;",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.path).toBe("src/newName.ts");
    expect(file!.oldPath).toBe("src/oldName.ts");
    expect(file!.additions).toBe(1);
    expect(file!.deletions).toBe(1);
  });

  it("parses a newly added file (/dev/null old side)", () => {
    const diff = [
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1;",
      "+export const b = 2;",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.path).toBe("src/new.ts");
    expect(file!.additions).toBe(2);
    expect(file!.hunks[0]!.lines.map((l) => l.newLine)).toEqual([1, 2]);
  });

  it("parses a deleted file (/dev/null new side)", () => {
    const diff = [
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const a = 1;",
      "-export const b = 2;",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.oldPath).toBe("src/gone.ts");
    expect(file!.deletions).toBe(2);
    expect(file!.additions).toBe(0);
  });

  it("ignores the no-newline-at-eof marker", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      "-const a = 1;",
      "\\ No newline at end of file",
      "+const a = 2;",
      "\\ No newline at end of file",
    ].join("\n");
    const [file] = parseUnifiedDiff(diff);
    expect(file!.hunks[0]!.lines).toHaveLength(2);
    expect(file!.additions).toBe(1);
    expect(file!.deletions).toBe(1);
  });
});

describe("isIgnoredPath (lockfiles & generated output)", () => {
  it.each([
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "Cargo.lock",
    "composer.lock",
    "Gemfile.lock",
    "poetry.lock",
    "apps/web/package-lock.json",
    "dist/index.js",
    "packages/api/build/output.js",
    "node_modules/react/index.js",
    "vendor/lib.php",
    "coverage/lcov.info",
    "public/app.min.js",
    "public/styles.min.css",
    "src/app.js.map",
    "src/__snapshots__/a.snap",
  ])("ignores %s", (path) => {
    expect(isIgnoredPath(path)).toBe(true);
  });

  it.each(["src/index.ts", "package.json", "src/lockfile.ts", "docs/dist-notes.md"])(
    "does not ignore %s",
    (path) => {
      expect(isIgnoredPath(path)).toBe(false);
    },
  );

  it("honours extra ignore globs", () => {
    expect(isIgnoredPath("src/generated/client.ts", ["src/generated/**"])).toBe(true);
    expect(isIgnoredPath("src/generated/deep/nested.ts", ["src/generated/**"])).toBe(true);
    expect(isIgnoredPath("docs/guide.md", ["docs/*.md"])).toBe(true);
    expect(isIgnoredPath("docs/sub/guide.md", ["docs/*.md"])).toBe(false);
    expect(isIgnoredPath("src/index.ts", ["src/generated/**"])).toBe(false);
  });
});

describe("estimateTokens", () => {
  it("estimates ~4 chars per token, rounding up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("x".repeat(400))).toBe(100);
  });
});

describe("filterAndChunk", () => {
  const bigFile = (path: string, chars: number): DiffFile => ({
    path,
    oldPath: path,
    isBinary: false,
    additions: 1,
    deletions: 0,
    hunks: [],
    raw: "x".repeat(chars),
  });

  it("skips binary and lockfile entries, keeps source files", () => {
    const diff = [
      fileDiff("src/a.ts", ["const a = 1;"]),
      "diff --git a/package-lock.json b/package-lock.json",
      "--- a/package-lock.json",
      "+++ b/package-lock.json",
      "@@ -1 +1 @@",
      "-{}",
      "+{}",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
    ].join("\n");
    const { files, skipped, chunks } = filterAndChunk(parseUnifiedDiff(diff));
    expect(files.map((f) => f.path)).toEqual(["src/a.ts"]);
    expect(skipped.map((f) => f.path)).toEqual(["package-lock.json", "logo.png"]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain("src/a.ts");
    expect(chunks[0]).not.toContain("package-lock");
  });

  it("caps the number of files reviewed", () => {
    const files = [bigFile("a.ts", 40), bigFile("b.ts", 40), bigFile("c.ts", 40)];
    const result = filterAndChunk(files, { maxFiles: 2 });
    expect(result.files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    expect(result.skipped.map((f) => f.path)).toEqual(["c.ts"]);
  });

  it("splits into chunks that respect the per-chunk token budget", () => {
    // Each file is 400 chars = 100 tokens; budget 250 => 2 files per chunk.
    const files = Array.from({ length: 5 }, (_, i) => bigFile(`f${i}.ts`, 400));
    const result = filterAndChunk(files, { maxTokensPerChunk: 250, maxTotalTokens: 10_000 });
    expect(result.chunks).toHaveLength(3);
    for (const chunk of result.chunks) {
      expect(estimateTokens(chunk)).toBeLessThanOrEqual(250);
    }
    expect(result.totalTokens).toBe(500);
    expect(result.files).toHaveLength(5);
    expect(result.skipped).toEqual([]);
  });

  it("skips files that would exceed the total token budget", () => {
    const files = [bigFile("a.ts", 400), bigFile("b.ts", 400), bigFile("c.ts", 40)];
    // Budget 210 tokens: a (100) + b (100) fit, c (10) still fits exactly.
    const fits = filterAndChunk(files, { maxTotalTokens: 210 });
    expect(fits.files.map((f) => f.path)).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(fits.totalTokens).toBe(210);
    // Budget 150: b is skipped, but the smaller c is still reviewed.
    const tight = filterAndChunk(files, { maxTotalTokens: 150 });
    expect(tight.files.map((f) => f.path)).toEqual(["a.ts", "c.ts"]);
    expect(tight.skipped.map((f) => f.path)).toEqual(["b.ts"]);
    expect(tight.totalTokens).toBeLessThanOrEqual(150);
  });

  it("returns no chunks for no files", () => {
    expect(filterAndChunk([])).toEqual({ files: [], skipped: [], chunks: [], totalTokens: 0 });
  });
});
