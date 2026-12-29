import { describe, it, expect } from "vitest";
import {
  applySnippet, assertFixableFile, countOccurrences, fileExcerpt,
  parseFixOutput, validateFix, MAX_FIX_FILE_BYTES, MAX_SNIPPET_CHARS,
} from "../src/services/autoFix";

const FILE = [
  "import jwt from 'jsonwebtoken';",
  "",
  "export function sign(payload: object) {",
  "  return jwt.sign(payload, 'hardcoded-secret');",
  "}",
  "",
].join("\n");
const ORIGINAL = "  return jwt.sign(payload, 'hardcoded-secret');";
const FIXED = "  return jwt.sign(payload, process.env.JWT_SECRET!);";

describe("validateFix", () => {
  it("accepts a verbatim, unique, different replacement", () => {
    expect(validateFix(FILE, ORIGINAL, FIXED)).toBeNull();
  });

  it("rejects a snippet that does not match the file verbatim", () => {
    expect(validateFix(FILE, "return jwt.sign(payload, 'some-other-secret');", FIXED))
      .toMatch(/does not match/);
  });

  it("rejects an ambiguous snippet that appears more than once", () => {
    const dup = "const a = 1;\nconst a = 1;\n";
    expect(validateFix(dup, "const a = 1;", "const a = 2;")).toMatch(/more than once/);
  });

  it("rejects identical, empty and oversized snippets", () => {
    expect(validateFix(FILE, ORIGINAL, ORIGINAL)).toMatch(/identical/);
    expect(validateFix(FILE, "  ", FIXED)).toMatch(/empty/);
    expect(validateFix(FILE, ORIGINAL, "x".repeat(MAX_SNIPPET_CHARS + 1))).toMatch(/too large/);
  });

  it("rejects control characters in snippets", () => {
    expect(validateFix(FILE, ORIGINAL, "return evil();\u0000")).toMatch(/control/);
  });
});

describe("applySnippet", () => {
  it("replaces exactly the matched snippet and leaves the rest untouched", () => {
    const out = applySnippet(FILE, ORIGINAL, FIXED);
    expect(out).toContain(FIXED);
    expect(out).not.toContain("hardcoded-secret");
    expect(out.split("\n")).toHaveLength(FILE.split("\n").length);
  });

  it("throws instead of guessing when the snippet is unsafe", () => {
    expect(() => applySnippet(FILE, "not in file", FIXED)).toThrow(/does not match/);
    expect(() => applySnippet("a\na\n", "a", "b")).toThrow(/more than once/);
  });

  it("treats $-patterns in the replacement literally", () => {
    expect(applySnippet("price = OLD;", "OLD", "$&-$'")).toBe("price = $&-$';");
  });
});

describe("countOccurrences", () => {
  it("counts non-overlapping matches", () => {
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "")).toBe(0);
    expect(countOccurrences("abc", "z")).toBe(0);
  });
});

describe("assertFixableFile", () => {
  it("accepts a normal text file", () => {
    expect(() => assertFixableFile(FILE, FILE.length)).not.toThrow();
  });

  it("rejects binary and oversized files", () => {
    expect(() => assertFixableFile("a\u0000b", 3)).toThrow(/binary/);
    expect(() => assertFixableFile("x", MAX_FIX_FILE_BYTES + 1)).toThrow(/too large/);
  });
});

describe("parseFixOutput", () => {
  const proposal = { explanation: "Use env secret.", originalSnippet: ORIGINAL, fixedSnippet: FIXED };

  it("parses bare JSON and fenced JSON", () => {
    expect(parseFixOutput(JSON.stringify(proposal))).toEqual(proposal);
    expect(parseFixOutput("```json\n" + JSON.stringify(proposal) + "\n```")).toEqual(proposal);
  });

  it("rejects extra keys, missing fields and non-JSON", () => {
    expect(parseFixOutput(JSON.stringify({ ...proposal, extra: 1 }))).toBeNull();
    expect(parseFixOutput(JSON.stringify({ explanation: "x" }))).toBeNull();
    expect(parseFixOutput("no json here")).toBeNull();
    expect(parseFixOutput("")).toBeNull();
  });
});

describe("fileExcerpt", () => {
  it("windows around the finding line", () => {
    const big = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
    const excerpt = fileExcerpt(big, 250);
    expect(excerpt).toContain("line 250");
    expect(excerpt).not.toContain("line 1\n");
    expect(excerpt.split("\n").length).toBeLessThanOrEqual(121);
  });
});
