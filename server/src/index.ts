
import { createApp } from "./app";
import { env } from "./config/env";
import { connectDb, disconnectDb } from "./config/db";
import { startWorker, stopWorker } from "./workers/reviewWorker";
import { logger } from "./utils/logger";

async function main(): Promise<void> {
  await connectDb();
  const app = createApp();
  const server = app.listen(env.PORT, () => logger.info(`API listening on port ${env.PORT}`));
  startWorker();
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully`);
    stopWorker();
    server.close(() => {
      void disconnectDb().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
main().catch((err: unknown) => {
  logger.error("Fatal boot error", { message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
