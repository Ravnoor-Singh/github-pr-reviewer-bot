
import { z } from "zod";
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
export const repoIdParam = z.object({ repoId: objectId });
export const reviewIdParam = z.object({ reviewId: objectId });
export const connectBody = z.object({ githubRepoId: z.number().int().positive() }).optional();
export const patchRepoBody = z.object({
  reviewEnabled: z.boolean().optional(),
  rules: z.object({
    autoReview: z.boolean().optional(), postSummaryComment: z.boolean().optional(),
    postInlineComments: z.boolean().optional(),
    enabledSeverities: z.array(z.enum(["critical", "warning", "suggestion"])).min(1).optional(),
    ignorePaths: z.array(z.string().max(200)).max(50).optional(),
    maxFilesPerReview: z.number().int().min(1).max(200).optional(),
    customInstructions: z.string().max(2000).nullable().optional(),
    fallbackRules: z.string().max(8000).nullable().optional(),
  }).optional(),
}).refine((v) => v.reviewEnabled !== undefined || v.rules !== undefined, "Nothing to update");
export const reviewsQuery = z.object({
  severity: z.enum(["critical", "warning", "suggestion"]).optional(),
  status: z.enum(["pending", "running", "completed", "failed", "skipped"]).optional(),
  repositoryId: objectId.optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const webhookPrPayload = z.object({
  action: z.string(),
  pull_request: z.object({ number: z.number(), title: z.string(),
    head: z.object({ sha: z.string(), ref: z.string() }),
    base: z.object({ sha: z.string(), ref: z.string() }) }),
  repository: z.object({ id: z.number(), full_name: z.string() }),
});
export const webhookPushPayload = z.object({
  ref: z.string(), after: z.string(),
  repository: z.object({ id: z.number(), full_name: z.string(), default_branch: z.string().optional() }),
});
