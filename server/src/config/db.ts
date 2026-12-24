
import mongoose from "mongoose";
import { env } from "./env";
import { logger } from "../utils/logger";

let connected = false;
export function isDbConnected(): boolean { return connected && mongoose.connection.readyState === 1; }

export async function connectDb(): Promise<boolean> {
  if (!env.MONGODB_URI) {
    logger.warn("MONGODB_URI not set — running without database (demo/health only). Set it in server/.env for full mode.");
    return false;
  }
  mongoose.connection.on("connected", () => { connected = true; logger.info("MongoDB connected"); });
  mongoose.connection.on("disconnected", () => { connected = false; logger.warn("MongoDB disconnected"); });
  mongoose.connection.on("error", (err: Error) => logger.error("MongoDB error", { message: err.message }));
  try {
    await mongoose.connect(env.MONGODB_URI, { maxPoolSize: 10, serverSelectionTimeoutMS: 8000 });
    connected = true;
    return true;
  } catch (err) {
    logger.error("MongoDB connection failed — continuing without DB", { message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
export async function disconnectDb(): Promise<void> {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  connected = false;
}
