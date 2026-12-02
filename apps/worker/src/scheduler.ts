import crypto from "node:crypto";
import type { PacingMode, PlatformId } from "@openstudy/core";

export interface WeeklyScheduleRule {
  id: string;
  userId: string;
  platform: PlatformId;
  homeworkUrl?: string;
  /** 0 = Sunday .. 6 = Saturday */
  dayOfWeek: number;
  /** "HH:MM" in 24h UTC */
  timeUtc: string;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  enabled: boolean;
  lastRunAt?: number;
}

export const MAX_SCHEDULES_PER_USER = 5;

export class WeeklyScheduleManager {
  private readonly rules = new Map<string, WeeklyScheduleRule>();

  createRule(input: Omit<WeeklyScheduleRule, "id">): WeeklyScheduleRule {
    if (this.listUserRules(input.userId).length >= MAX_SCHEDULES_PER_USER) {
      throw new Error(`Maximum ${MAX_SCHEDULES_PER_USER} weekly schedules allowed per user.`);
    }
    if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6) {
      throw new Error("dayOfWeek must be 0..6.");
    }
    if (!/^\d{2}:\d{2}$/.test(input.timeUtc)) {
      throw new Error("timeUtc must be HH:MM.");
    }
    const rule: WeeklyScheduleRule = {
      ...input,
      id: crypto.randomUUID().slice(0, 10)
    };
    this.rules.set(rule.id, rule);
    return rule;
  }

  listUserRules(userId: string): WeeklyScheduleRule[] {
    return [...this.rules.values()].filter((r) => r.userId === userId);
  }

  getDueRules(nowMs = Date.now()): WeeklyScheduleRule[] {
    const d = new Date(nowMs);
    const day = d.getUTCDay();
    const hhmm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;

    return [...this.rules.values()].filter((r) => {
      if (!r.enabled) return false;
      if (r.dayOfWeek !== day || r.timeUtc !== hhmm) return false;
      if (r.lastRunAt && nowMs - r.lastRunAt < 60_000) return false;
      return true;
    });
  }

  markExecuted(ruleId: string, nowMs = Date.now()): void {
    const r = this.rules.get(ruleId);
    if (r) r.lastRunAt = nowMs;
  }

  exportState(): WeeklyScheduleRule[] {
    return [...this.rules.values()];
  }

  loadState(items: WeeklyScheduleRule[]): void {
    this.rules.clear();
    for (const r of items) this.rules.set(r.id, r);
  }
}
