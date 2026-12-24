
import express, { Express, Request, Response, NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import compression from "compression";
import cookieParser from "cookie-parser";
import { env } from "./config/env";
import { router } from "./routes/index";
import { githubWebhook } from "./controllers/webhook";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { asyncHandler } from "./middleware/validate";
import { globalLimiter, webhookLimiter } from "./middleware/rateLimit";
import { isDbConnected } from "./config/db";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF defense-in-depth on top of SameSite cookies: browsers always send
 * Origin on mutating requests, so a cross-origin Origin is rejected outright.
 * Non-browser clients (no Origin header) are unaffected. The GitHub webhook
 * is exempt — it is authenticated by HMAC signature, not cookies.
 */
function originGuard(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATING.has(req.method) || req.path === "/api/webhooks/github") return next();
  const origin = req.header("origin");
  if (origin !== undefined && origin !== env.CLIENT_URL) {
    res.status(403).json({ error: "Cross-origin request rejected", code: "FORBIDDEN_ORIGIN" });
    return;
  }
  const fetchSite = req.header("sec-fetch-site");
  // The intended deployment IS cross-site (vercel.app client -> onrender.com
  // API), so Sec-Fetch-Site: cross-site must not reject requests whose Origin
  // is exactly the allowlisted client. Only cross-site requests without that
  // exact Origin are CSRF-suspicious.
  if (fetchSite === "cross-site" && origin !== env.CLIENT_URL) {
    res.status(403).json({ error: "Cross-site request rejected", code: "FORBIDDEN_ORIGIN" });
    return;
  }
  next();
}

export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("etag", "strong");
  app.set("trust proxy", env.TRUST_PROXY_HOPS === 0 ? false : env.TRUST_PROXY_HOPS);
  app.use(helmet({
    contentSecurityPolicy: { useDefaults: false, directives: {
      defaultSrc: ["'none'"], frameAncestors: ["'none'"],
      baseUri: ["'none'"], formAction: ["'none'"],
    } },
    crossOriginResourcePolicy: false, // API is consumed cross-origin by the client (CORS-guarded)
    referrerPolicy: { policy: "no-referrer" },
  }));
  // Exact-origin allowlist only — never reflect arbitrary origins with credentials.
  app.use(cors({
    origin: (origin, callback) => callback(null, origin === undefined || origin === env.CLIENT_URL),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
    maxAge: 600,
  }));
  app.use(compression({ threshold: 1024 }));
  app.use(cookieParser());
  app.use(originGuard);
  app.use(globalLimiter);
  // Webhook raw body MUST be mounted before express.json() for HMAC verification
  // over the exact bytes GitHub signed. Any content type is accepted here so a
  // mislabelled delivery still gets signature-checked instead of misparsed.
  app.post("/api/webhooks/github", webhookLimiter,
    express.raw({ type: () => true, limit: "5mb" }),
    asyncHandler(githubWebhook));
  app.use(express.json({ limit: "256kb" }));
  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ data: { status: "ok", db: isDbConnected() ? "connected" : "not-configured",
      llmProvider: env.LLM_PROVIDER, time: new Date().toISOString() } });
  });
  app.use("/api", router);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
