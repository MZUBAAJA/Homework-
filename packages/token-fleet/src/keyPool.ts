import crypto from "node:crypto";
import type { FleetKeyRecord, ProviderId } from "@openstudy/core";

export interface KeyPoolOptions {
  /** Default cooldown when a 429 lacks reset headers (default: 60s). */
  defaultCooldownMs?: number;
  /** Maximum exponential backoff cap (default: 15m). */
  maxCooldownMs?: number;
}

export interface RateLimitHint {
  retryAfterHeader?: string | null;
  resetRequestsHeader?: string | null;
  resetTokensHeader?: string | null;
  cooldownMsOverride?: number;
  reason?: string;
}

export interface ProviderPoolStats {
  provider: ProviderId;
  total: number;
  active: number;
  rateLimited: number;
  invalid: number;
  nextResetAt: number | null;
}

const PROVIDERS: ProviderId[] = ["nvidia", "gemini", "groq", "openai"];

/**
 * Parses duration strings like "1m30s", "45s", "500ms", numeric seconds ("12"),
 * or HTTP-date strings into milliseconds.
 */
export function parseResetDurationMs(raw: string | null | undefined, now = Date.now()): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs * 1000) : null;
  }

  let totalMs = 0;
  let matched = false;
  const unitRegex = /(\d+(?:\.\d+)?)(ms|s|m|h)/gi;
  for (const m of trimmed.matchAll(unitRegex)) {
    matched = true;
    const val = Number(m[1]);
    const unit = (m[2] ?? "").toLowerCase();
    if (unit === "ms") totalMs += val;
    else if (unit === "s") totalMs += val * 1000;
    else if (unit === "m") totalMs += val * 60_000;
    else if (unit === "h") totalMs += val * 3_600_000;
  }
  if (matched && totalMs > 0) return Math.ceil(totalMs);

  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return null;
}

export class KeyPool {
  private readonly keys = new Map<string, FleetKeyRecord>();
  private readonly dedupIndex = new Set<string>();
  private readonly defaultCooldownMs: number;
  private readonly maxCooldownMs: number;

  constructor(options: KeyPoolOptions = {}) {
    this.defaultCooldownMs = options.defaultCooldownMs ?? 60_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 15 * 60_000;
  }

  private dedupKey(provider: ProviderId, apiKey: string): string {
    return `${provider}:${apiKey}`;
  }

  addKey(provider: ProviderId, rawApiKey: string, label?: string): FleetKeyRecord | null {
    const apiKey = rawApiKey.trim();
    if (!apiKey) return null;
    const dedup = this.dedupKey(provider, apiKey);
    if (this.dedupIndex.has(dedup)) return null;

    const id = crypto.createHash("sha256").update(dedup).digest("hex").slice(0, 16);
    const record: FleetKeyRecord = {
      id,
      provider,
      apiKey,
      label,
      status: "active",
      cooldownUntil: 0,
      consecutiveRateLimits: 0,
      totalRequests: 0,
      totalErrors: 0,
      avgLatencyMs: 0,
      lastUsedAt: 0
    };
    this.keys.set(id, record);
    this.dedupIndex.add(dedup);
    return record;
  }

  addKeysBulk(items: Array<{ provider: ProviderId; apiKey: string; label?: string }>): number {
    let added = 0;
    for (const item of items) {
      if (this.addKey(item.provider, item.apiKey, item.label)) added++;
    }
    return added;
  }

  importFromText(provider: ProviderId, rawText: string): number {
    const tokens = rawText
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .flatMap((line) => line.split(/[,;\s]+/))
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    return this.addKeysBulk(tokens.map((apiKey) => ({ provider, apiKey })));
  }

  /** Promotes any rate-limited keys whose cooldown window has elapsed. */
  refreshExpiredCooldowns(now = Date.now()): number {
    let restored = 0;
    for (const rec of this.keys.values()) {
      if (rec.status === "rate_limited" && now >= rec.cooldownUntil) {
        rec.status = "active";
        rec.cooldownUntil = 0;
        restored++;
      }
    }
    return restored;
  }

  /**
   * Acquires the next eligible active key for `provider`, automatically
   * restoring any keys whose rate-limit reset window has passed.
   */
  acquire(provider: ProviderId, now = Date.now()): FleetKeyRecord | null {
    this.refreshExpiredCooldowns(now);

    const candidates: FleetKeyRecord[] = [];
    for (const rec of this.keys.values()) {
      if (rec.provider === provider && rec.status === "active") {
        candidates.push(rec);
      }
    }
    if (candidates.length === 0) return null;

    // Prefer least-recently-used keys, breaking ties by lowest latency.
    candidates.sort((a, b) => {
      if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt - b.lastUsedAt;
      return a.avgLatencyMs - b.avgLatencyMs;
    });

    const chosen = candidates[0]!;
    chosen.lastUsedAt = now;
    chosen.totalRequests++;
    return chosen;
  }

  markSuccess(keyId: string, latencyMs: number): void {
    const rec = this.keys.get(keyId);
    if (!rec) return;
    rec.status = "active";
    rec.cooldownUntil = 0;
    rec.consecutiveRateLimits = 0;
    rec.avgLatencyMs =
      rec.avgLatencyMs === 0 ? latencyMs : Math.round(rec.avgLatencyMs * 0.7 + latencyMs * 0.3);
  }

  /**
   * Keeps the key in the pool in `rate_limited` status until its reset time,
   * so subsequent calls rotate to the next available key in the pool.
   */
  markRateLimited(keyId: string, hint: RateLimitHint = {}, now = Date.now()): number {
    const rec = this.keys.get(keyId);
    if (!rec) return 0;

    rec.consecutiveRateLimits++;
    rec.totalErrors++;
    rec.lastError = hint.reason ?? "rate_limited";

    const headerWait =
      hint.cooldownMsOverride ??
      parseResetDurationMs(hint.retryAfterHeader, now) ??
      parseResetDurationMs(hint.resetRequestsHeader, now) ??
      parseResetDurationMs(hint.resetTokensHeader, now);

    const backoffWait = Math.min(
      this.defaultCooldownMs * 2 ** Math.max(0, rec.consecutiveRateLimits - 1),
      this.maxCooldownMs
    );

    const waitMs = Math.max(1_000, headerWait ?? backoffWait);
    rec.status = "rate_limited";
    rec.cooldownUntil = now + waitMs;
    return rec.cooldownUntil;
  }

  markInvalid(keyId: string, reason = "invalid_api_key"): void {
    const rec = this.keys.get(keyId);
    if (!rec) return;
    rec.status = "invalid";
    rec.totalErrors++;
    rec.lastError = reason;
  }

  getById(keyId: string): FleetKeyRecord | undefined {
    return this.keys.get(keyId);
  }

  getStats(now = Date.now()): Record<ProviderId, ProviderPoolStats> {
    this.refreshExpiredCooldowns(now);
    const result = {} as Record<ProviderId, ProviderPoolStats>;
    for (const p of PROVIDERS) {
      result[p] = {
        provider: p,
        total: 0,
        active: 0,
        rateLimited: 0,
        invalid: 0,
        nextResetAt: null
      };
    }

    for (const rec of this.keys.values()) {
      const bucket = result[rec.provider];
      bucket.total++;
      if (rec.status === "active") bucket.active++;
      else if (rec.status === "invalid") bucket.invalid++;
      else if (rec.status === "rate_limited") {
        bucket.rateLimited++;
        if (bucket.nextResetAt === null || rec.cooldownUntil < bucket.nextResetAt) {
          bucket.nextResetAt = rec.cooldownUntil;
        }
      }
    }
    return result;
  }

  exportSnapshot(): FleetKeyRecord[] {
    return [...this.keys.values()].map((k) => ({ ...k }));
  }

  loadSnapshot(records: FleetKeyRecord[]): void {
    this.keys.clear();
    this.dedupIndex.clear();
    for (const rec of records) {
      this.keys.set(rec.id, { ...rec });
      this.dedupIndex.add(this.dedupKey(rec.provider, rec.apiKey));
    }
  }
}
