
import express, { Express } from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { env } from "./config/env";
import { router } from "./routes/index";
import { githubWebhook } from "./controllers/webhook";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { asyncHandler } from "./middleware/validate";
import { isDbConnected } from "./config/db";

export function createApp(): Express {
  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: [env.CLIENT_URL], credentials: true }));
  app.use(cookieParser());
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false }));
  // Webhook raw body MUST be mounted before express.json() for HMAC verification.
  app.post("/api/webhooks/github", express.raw({ type: "application/json", limit: "5mb" }),
    asyncHandler(githubWebhook));
  app.use(express.json({ limit: "1mb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ data: { status: "ok", db: isDbConnected() ? "connected" : "not-configured",
      llmProvider: env.LLM_PROVIDER, time: new Date().toISOString() } });
  });
  app.use("/api", router);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
