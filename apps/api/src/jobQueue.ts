import type { PacingMode, PlatformId } from "@openstudy/core";

export interface DurableJobRecord {
  jobId: string;
  userId: string;
  homeworkUrl?: string;
  platform: PlatformId;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  status: "queued" | "running" | "completed" | "failed";
  detail?: string;
  completedQuestionIndex: number;
  verifiedCount: number;
  failedQuestionIds: string[];
  leaseOwner?: string;
  leaseExpiresAt?: number;
  heartbeatAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueJobInput {
  jobId: string;
  userId: string;
  homeworkUrl?: string;
  platform: PlatformId;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
}

/**
 * Durable, lease-based job queue with per-(userId, platform) overlap protection,
 * heartbeats, and per-question checkpoints.
 */
export class DurableJobStore {
  private readonly jobs = new Map<string, DurableJobRecord>();

  enqueue(input: EnqueueJobInput, now = Date.now()): { ok: true; job: DurableJobRecord } | { ok: false; reason: string; activeJobId: string } {
    for (const existing of this.jobs.values()) {
      if (
        existing.userId === input.userId &&
        existing.platform === input.platform &&
        (existing.status === "queued" || existing.status === "running")
      ) {
        return {
          ok: false,
          reason: `An active ${input.platform} job is already running or queued for this account.`,
          activeJobId: existing.jobId
        };
      }
    }

    const job: DurableJobRecord = {
      jobId: input.jobId,
      userId: input.userId,
      homeworkUrl: input.homeworkUrl,
      platform: input.platform,
      pacingMode: input.pacingMode,
      targetDurationMinutes: input.targetDurationMinutes,
      status: "queued",
      completedQuestionIndex: 0,
      verifiedCount: 0,
      failedQuestionIds: [],
      createdAt: now,
      updatedAt: now
    };
    this.jobs.set(job.jobId, job);
    return { ok: true, job };
  }

  acquireLease(workerId: string, leaseMs = 60_000, now = Date.now()): DurableJobRecord | null {
    for (const job of this.jobs.values()) {
      const isQueued = job.status === "queued";
      const isExpiredLease =
        job.status === "running" && (job.leaseExpiresAt ?? 0) > 0 && (job.leaseExpiresAt ?? 0) <= now;
      if (isQueued || isExpiredLease) {
        job.status = "running";
        job.leaseOwner = workerId;
        job.heartbeatAt = now;
        job.leaseExpiresAt = now + leaseMs;
        job.updatedAt = now;
        return job;
      }
    }
    return null;
  }

  heartbeat(jobId: string, workerId: string, leaseMs = 60_000, now = Date.now()): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "running" || job.leaseOwner !== workerId) return false;
    job.heartbeatAt = now;
    job.leaseExpiresAt = now + leaseMs;
    job.updatedAt = now;
    return true;
  }

  checkpoint(
    jobId: string,
    workerId: string,
    completedQuestionIndex: number,
    verifiedCount: number,
    detail?: string,
    now = Date.now()
  ): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "running" || job.leaseOwner !== workerId) return false;
    job.completedQuestionIndex = Math.max(job.completedQuestionIndex, completedQuestionIndex);
    job.verifiedCount = Math.max(job.verifiedCount, verifiedCount);
    if (detail) job.detail = detail;
    job.heartbeatAt = now;
    job.updatedAt = now;
    return true;
  }

  complete(jobId: string, workerId: string, detail: string, failedQuestionIds: string[] = [], now = Date.now()): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.leaseOwner !== workerId) return false;
    job.status = "completed";
    job.detail = detail;
    job.failedQuestionIds = failedQuestionIds;
    job.leaseOwner = undefined;
    job.leaseExpiresAt = undefined;
    job.updatedAt = now;
    return true;
  }

  fail(jobId: string, workerId: string, error: string, now = Date.now()): boolean {
    const job = this.jobs.get(jobId);
    if (!job || (job.leaseOwner && job.leaseOwner !== workerId)) return false;
    job.status = "failed";
    job.detail = error;
    job.leaseOwner = undefined;
    job.leaseExpiresAt = undefined;
    job.updatedAt = now;
    return true;
  }

  getJob(jobId: string): DurableJobRecord | null {
    return this.jobs.get(jobId) ?? null;
  }

  listByUser(userId: string): DurableJobRecord[] {
    return Array.from(this.jobs.values())
      .filter((j) => j.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  exportState(): DurableJobRecord[] {
    return Array.from(this.jobs.values());
  }

  loadState(records: DurableJobRecord[]): void {
    this.jobs.clear();
    for (const r of records) {
      this.jobs.set(r.jobId, r);
    }
  }
}
