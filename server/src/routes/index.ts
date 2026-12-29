
import { Router } from "express";
import { requireAuth, requireWriteAccess, blockDemoMutations } from "../middleware/auth";
import { validate, asyncHandler } from "../middleware/validate";
import { authLimiter, rerunLimiter } from "../middleware/rateLimit";
import { githubLogin, githubCallback, me, logout, demoLogin } from "../controllers/auth";
import { listRepos, connectRepo, patchRepo, disconnectRepo } from "../controllers/repos";
import { listReviews, getReview, rerunReview, analyticsOverview } from "../controllers/reviews";
import { previewFix, applyFix } from "../controllers/fixes";
import { getLlmSettings, saveLlmSettings, deleteLlmKey, testLlmSettings } from "../controllers/settings";
import { repoIdParam, reviewIdParam, patchRepoBody, reviewsQuery, llmSettingsBody, llmTestBody, fixCommentParam, fixApplyBody } from "../validators/schemas";
import { z } from "zod";

export const router = Router();
// Demo sessions are read-only on EVERY mutating route, enforced up front.
router.use(blockDemoMutations);
router.get("/auth/github", authLimiter, githubLogin);
router.get("/auth/github/callback", authLimiter, asyncHandler(githubCallback));
router.get("/auth/me", requireAuth, asyncHandler(me));
router.post("/auth/logout", authLimiter, logout);
router.post("/auth/demo", authLimiter, asyncHandler(demoLogin));

const connectParam = z.object({ repoId: z.string().min(1).max(200) });
router.get("/repos", requireAuth, asyncHandler(listRepos));
router.post("/repos/:repoId/connect", requireAuth, requireWriteAccess,
  validate({ params: connectParam }), asyncHandler(connectRepo));
router.patch("/repos/:repoId", requireAuth, requireWriteAccess,
  validate({ params: repoIdParam, body: patchRepoBody }), asyncHandler(patchRepo));
router.delete("/repos/:repoId", requireAuth, requireWriteAccess,
  validate({ params: repoIdParam }), asyncHandler(disconnectRepo));

router.get("/reviews", requireAuth, validate({ query: reviewsQuery }), asyncHandler(listReviews));
router.get("/reviews/:reviewId", requireAuth, validate({ params: reviewIdParam }), asyncHandler(getReview));
router.post("/reviews/:reviewId/rerun", requireAuth, requireWriteAccess, rerunLimiter,
  validate({ params: reviewIdParam }), asyncHandler(rerunReview));
router.post("/reviews/:reviewId/comments/:commentId/fix/preview", requireAuth, requireWriteAccess, rerunLimiter,
  validate({ params: fixCommentParam }), asyncHandler(previewFix));
router.post("/reviews/:reviewId/comments/:commentId/fix/apply", requireAuth, requireWriteAccess, rerunLimiter,
  validate({ params: fixCommentParam, body: fixApplyBody }), asyncHandler(applyFix));
router.get("/analytics/overview", requireAuth, asyncHandler(analyticsOverview));

router.get("/settings/llm", requireAuth, asyncHandler(getLlmSettings));
router.put("/settings/llm", requireAuth, requireWriteAccess,
  validate({ body: llmSettingsBody }), asyncHandler(saveLlmSettings));
router.delete("/settings/llm/key", requireAuth, requireWriteAccess, asyncHandler(deleteLlmKey));
router.post("/settings/llm/test", requireAuth, requireWriteAccess, rerunLimiter,
  validate({ body: llmTestBody }), asyncHandler(testLlmSettings));
