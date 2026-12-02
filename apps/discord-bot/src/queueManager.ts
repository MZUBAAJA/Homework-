import crypto from "node:crypto";
import {
  MAX_INTERVAL_MINUTES,
  type AuthMode,
  type LoginType,
  type PacingMode,
  type PlatformId
} from "@senai/core";

export interface QueuedHomeworkJob {
  jobId: string;
  discordUserId: string;
  platform: PlatformId;
  school?: string;
  authMode: AuthMode;
  loginType?: LoginType;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  status: "queued" | "running" | "correcting" | "completed" | "failed";
  createdAt: number;
}

export interface EnqueueJobInput {
  discordUserId: string;
  platform: PlatformId;
  school?: string;
  authMode: AuthMode;
  loginType?: LoginType;
  pacingMode: PacingMode;
  targetDurationMinutes?: number;
}

export type DmProgressCallback = (discordUserId: string, message: string) => Promise<void> | void;

export class QueueManager {
  private readonly jobs: QueuedHomeworkJob[] = [];

  constructor(private readonly onDmProgress?: DmProgressCallback) {}

  async enqueue(input: EnqueueJobInput): Promise<{ job: QueuedHomeworkJob; position: number }> {
    let targetMinutes = 0;
    if (input.pacingMode === "interval") {
      const requested = input.targetDurationMinutes ?? 15;
      if (!Number.isFinite(requested) || requested < 1 || requested > MAX_INTERVAL_MINUTES) {
        throw new Error(
          `Custom interval must be between 1 and ${MAX_INTERVAL_MINUTES} minutes (2 hours 30 minutes).`
        );
      }
      targetMinutes = Math.round(requested);
    }

    const job: QueuedHomeworkJob = {
      jobId: crypto.randomUUID().slice(0, 8),
      discordUserId: input.discordUserId,
      platform: input.platform,
      school: input.school,
      authMode: input.authMode,
      loginType: input.loginType,
      pacingMode: input.pacingMode,
      targetDurationMinutes: targetMinutes,
      status: "queued",
      createdAt: Date.now()
    };

    this.jobs.push(job);
    const position = this.getQueuePosition(job.jobId);

    if (this.onDmProgress) {
      const modeText =
        job.pacingMode === "instant" ? "Instant" : `${job.targetDurationMinutes} min interval`;
      await this.onDmProgress(
        job.discordUserId,
        `Joined queue for **${job.platform}** (Job \`${job.jobId}\`, Position #${position}, Mode: ${modeText}).`
      );
    }

    return { job, position };
  }

  getQueuePosition(jobId: string): number {
    const active = this.jobs.filter((j) => j.status === "queued" || j.status === "running");
    const idx = active.findIndex((j) => j.jobId === jobId);
    return idx === -1 ? 0 : idx + 1;
  }

  getUserJobs(discordUserId: string): QueuedHomeworkJob[] {
    return this.jobs.filter((j) => j.discordUserId === discordUserId);
  }

  getStats(): { total: number; queued: number; running: number; completed: number } {
    return {
      total: this.jobs.length,
      queued: this.jobs.filter((j) => j.status === "queued").length,
      running: this.jobs.filter((j) => j.status === "running" || j.status === "correcting").length,
      completed: this.jobs.filter((j) => j.status === "completed").length
    };
  }

  async reportProgress(jobId: string, status: QueuedHomeworkJob["status"], detail: string): Promise<void> {
    const job = this.jobs.find((j) => j.jobId === jobId);
    if (!job) return;
    job.status = status;
    if (this.onDmProgress) {
      await this.onDmProgress(job.discordUserId, `[${job.platform} | ${job.jobId}] ${detail}`);
    }
  }
}
