
import { z } from "zod";
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
export const repoIdParam = z.object({ repoId: objectId });
export const reviewIdParam = z.object({ reviewId: objectId });
export const connectBody = z.object({ githubRepoId: z.number().int().positive() }).optional();

const noControlChars = (max: number) =>
  z.string().max(max).refine((v) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v), "Control characters not allowed");

export const patchRepoBody = z.object({
  reviewEnabled: z.boolean().optional(),
  rules: z.object({
    autoReview: z.boolean().optional(), postSummaryComment: z.boolean().optional(),
    postInlineComments: z.boolean().optional(),
    enabledSeverities: z.array(z.enum(["critical", "warning", "suggestion"])).min(1).max(3).optional(),
    ignorePaths: z.array(noControlChars(200)).max(50).optional(),
    maxFilesPerReview: z.number().int().min(1).max(100).optional(),
    customInstructions: noControlChars(2000).nullable().optional(),
    fallbackRules: noControlChars(8000).nullable().optional(),
  }).strict().optional(),
}).strict().refine((v) => v.reviewEnabled !== undefined || v.rules !== undefined, "Nothing to update");
export const reviewsQuery = z.object({
  severity: z.enum(["critical", "warning", "suggestion"]).optional(),
  status: z.enum(["pending", "running", "completed", "failed", "skipped"]).optional(),
  repositoryId: objectId.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const sha = z.string().regex(/^[0-9a-f]{40,64}$/i, "Invalid SHA");
const gitRef = z.string().min(1).max(255).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Invalid ref");
const repoRef = z.object({
  id: z.number().int().positive(),
  full_name: z.string().min(3).max(200).regex(/^[^/\s]+\/[^/\s]+$/, "Invalid full_name"),
});
export const webhookPrPayload = z.object({
  action: z.string().min(1).max(50),
  pull_request: z.object({
    number: z.number().int().positive().max(10_000_000),
    title: z.string().max(1000),
    head: z.object({ sha, ref: gitRef }),
    base: z.object({ sha, ref: gitRef }),
  }),
  repository: repoRef,
});
export const webhookPushPayload = z.object({
  ref: gitRef,
  after: sha,
  repository: repoRef.extend({ default_branch: gitRef.optional() }),
});

export const llmSettingsBody = z.object({
  provider: z.enum(["gemini", "anthropic", "openai"]),
  model: z.string().trim().min(1).max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Invalid model name"),
  // Optional on update (keep stored key); required when no key is stored yet.
  apiKey: z.string().trim().min(10).max(500)
    .refine((v) => !/\s/.test(v), "API key must not contain whitespace").optional(),
}).strict();
export const llmTestBody = llmSettingsBody.partial().strict();

export const fixCommentParam = z.object({ reviewId: objectId, commentId: objectId });
// Snippets are code: newlines/tabs allowed, other control chars rejected.
// Length caps mirror MAX_SNIPPET_CHARS in services/autoFix.
const snippet = z.string().min(1).max(8000)
  .refine((v) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v), "Control characters not allowed");
export const fixApplyBody = z.object({
  originalSnippet: snippet,
  fixedSnippet: snippet,
  headSha: sha,
  fileSha: sha,
}).strict();
