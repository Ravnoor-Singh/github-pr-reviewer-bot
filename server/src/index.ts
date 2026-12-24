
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
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully`);
    // Hard deadline: never hang a deploy waiting on a stuck connection/job.
    setTimeout(() => process.exit(1), 35000).unref();
    const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    // Drain HTTP and the in-flight review job before dropping Mongo.
    await Promise.all([serverClosed, stopWorker()]);
    await disconnectDb();
    logger.info("Shutdown complete");
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (reason: unknown) => {
    logger.error("Unhandled rejection", { message: reason instanceof Error ? reason.message : String(reason) });
  });
  process.on("uncaughtException", (err: Error) => {
    logger.error("Uncaught exception", { message: err.message });
    void shutdown("uncaughtException");
  });
}
main().catch((err: unknown) => {
  logger.error("Fatal boot error", { message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
