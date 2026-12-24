
import { Response } from "express";

/**
 * Cache headers for authenticated GETs. `private` keeps shared caches out;
 * the browser may reuse briefly and revalidate with the strong ETag Express
 * emits (If-None-Match -> 304). Vary on Cookie so a demo and a real session
 * in the same browser never share a cached response.
 */
export function setPrivateCache(res: Response, maxAgeSeconds: number): void {
  res.setHeader("Cache-Control", `private, max-age=${maxAgeSeconds}, stale-while-revalidate=60`);
  res.setHeader("Vary", "Cookie, Origin");
}
