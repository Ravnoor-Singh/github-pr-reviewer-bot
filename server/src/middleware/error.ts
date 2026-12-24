
import { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/errors";
import { logger } from "../utils/logger";

interface HttpishError { type?: string; status?: number; statusCode?: number; name?: string; code?: number; }

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message, code: err.code, ...(err.details !== undefined ? { details: err.details } : {}) });
    return;
  }
  const e = (err ?? {}) as HttpishError;
  // Body-parser failures are client errors, not 500s.
  if (e.type === "entity.too.large") {
    res.status(413).json({ error: "Request body too large", code: "PAYLOAD_TOO_LARGE" }); return;
  }
  if (e.type === "entity.parse.failed" || (err instanceof SyntaxError && (e.status === 400 || e.statusCode === 400))) {
    res.status(400).json({ error: "Malformed JSON body", code: "BAD_REQUEST" }); return;
  }
  // Mongoose: invalid ObjectId / validation -> 400, duplicate key -> 409.
  if (e.name === "CastError" || e.name === "ValidationError") {
    res.status(400).json({ error: "Invalid request data", code: "BAD_REQUEST" }); return;
  }
  if (e.code === 11000) {
    res.status(409).json({ error: "Resource already exists", code: "CONFLICT" }); return;
  }
  // Never leak internal messages/stacks (they can embed tokens or DB details).
  logger.error("Unhandled error", { message: err instanceof Error ? err.message : String(err) });
  res.status(500).json({ error: "Internal server error", code: "INTERNAL" });
}
export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: "Route not found", code: "NOT_FOUND" });
}
