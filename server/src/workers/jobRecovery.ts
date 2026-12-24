/**
 * Stale-job detection shared by the worker (reclaim/recovery) and the
 * rerun endpoint (dedupe must not block forever on a wedged job).
 *
 * A healthy queued job is claimed within seconds (worker ticks every 3s)
 * and a healthy running job heartbeats every 30s, so anything active but
 * untouched for STALE_JOB_MS is orphaned: its worker died, the instance
 * was replaced mid-flight (Render cold start / deploy), or a tick wedged.
 */
export const STALE_JOB_MS = 5 * 60 * 1000;

export interface JobLiveness {
  status: string;
  createdAt?: Date | null;
  updatedAt?: Date | null;
  availableAt?: Date | null;
  lockedAt?: Date | null;
  lockExpiresAt?: Date | null;
  heartbeatAt?: Date | null;
}

const ms = (d: Date | null | undefined): number | null =>
  d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null;

/** True when a queued/running job shows no sign of life for STALE_JOB_MS. */
export function isStaleActiveJob(job: JobLiveness, now: Date = new Date()): boolean {
  const cutoff = now.getTime() - STALE_JOB_MS;
  if (job.status === "queued") {
    // A job scheduled for a future retry-backoff is waiting, not stuck.
    const available = ms(job.availableAt);
    if (available !== null && available > now.getTime()) return false;
    const since = ms(job.updatedAt) ?? ms(job.createdAt);
    return since !== null && since < cutoff;
  }
  if (job.status === "running") {
    const lockExpiry = ms(job.lockExpiresAt);
    if (lockExpiry !== null && lockExpiry < now.getTime()) return true;
    const lastBeat = ms(job.heartbeatAt) ?? ms(job.lockedAt) ?? ms(job.updatedAt);
    return lastBeat !== null && lastBeat < cutoff;
  }
  return false;
}

/** Mongo filter matching orphaned running jobs (dead worker / lost lock). */
export function staleRunningFilter(now: Date): Record<string, unknown> {
  const cutoff = new Date(now.getTime() - STALE_JOB_MS);
  return {
    status: "running",
    $or: [
      { lockExpiresAt: { $lt: now } },
      { heartbeatAt: { $lt: cutoff } },
      { heartbeatAt: null, lockedAt: { $lt: cutoff } },
      { heartbeatAt: null, lockedAt: null, updatedAt: { $lt: cutoff } },
    ],
  };
}

/** Mongo filter matching queued jobs no worker has claimed in time. */
export function staleQueuedFilter(now: Date): Record<string, unknown> {
  const cutoff = new Date(now.getTime() - STALE_JOB_MS);
  return { status: "queued", availableAt: { $lte: now }, updatedAt: { $lt: cutoff } };
}
