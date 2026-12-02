import { describe, expect, it } from "vitest";
import { KeyPool, parseResetDurationMs } from "./keyPool.js";

describe("parseResetDurationMs", () => {
  it("parses seconds, compound durations, and milliseconds", () => {
    expect(parseResetDurationMs("30")).toBe(30_000);
    expect(parseResetDurationMs("1m30s")).toBe(90_000);
    expect(parseResetDurationMs("500ms")).toBe(500);
  });
});

describe("KeyPool", () => {
  it("imports mass keys in bulk and deduplicates", () => {
    const pool = new KeyPool();
    const added = pool.importFromText(
      "groq",
      `
      # comment line
      gsk_key_1
      gsk_key_2, gsk_key_1
      gsk_key_3
      `
    );
    expect(added).toBe(3);
    expect(pool.getStats().groq.total).toBe(3);
    expect(pool.getStats().groq.active).toBe(3);
  });

  it("keeps rate-limited keys until reset, rotates to next key, and auto-restores after reset", () => {
    const pool = new KeyPool({ defaultCooldownMs: 60_000 });
    const k1 = pool.addKey("openai", "sk-1")!;
    const k2 = pool.addKey("openai", "sk-2")!;

    let now = 1_000_000;
    const first = pool.acquire("openai", now)!;
    expect(first.id).toBe(k1.id);

    // Hit rate limit with Retry-After: 45s -> k1 stays in pool, rotates to k2
    const resetAt = pool.markRateLimited(k1.id, { retryAfterHeader: "45" }, now);
    expect(resetAt).toBe(now + 45_000);
    expect(pool.getById(k1.id)?.status).toBe("rate_limited");
    expect(pool.getStats(now).openai).toMatchObject({
      total: 2,
      active: 1,
      rateLimited: 1,
      nextResetAt: now + 45_000
    });

    const second = pool.acquire("openai", now + 100)!;
    expect(second.id).toBe(k2.id);

    // If k2 also hits limit, pool returns null until earliest reset
    pool.markRateLimited(k2.id, { retryAfterHeader: "60" }, now + 100);
    expect(pool.acquire("openai", now + 10_000)).toBeNull();

    // Advance past k1's 45s reset: k1 is automatically restored and acquired!
    const restored = pool.acquire("openai", now + 45_001)!;
    expect(restored.id).toBe(k1.id);
    expect(pool.getById(k1.id)?.status).toBe("active");
  });

  it("marks invalid keys separately without deleting rate-limited keys", () => {
    const pool = new KeyPool();
    const k1 = pool.addKey("nvidia", "nvapi-1")!;
    const k2 = pool.addKey("nvidia", "nvapi-2")!;

    pool.markInvalid(k1.id, "HTTP 401");
    pool.markRateLimited(k2.id, { retryAfterHeader: "10" }, 10_000);

    expect(pool.getStats(10_000).nvidia).toMatchObject({
      total: 2,
      active: 0,
      rateLimited: 1,
      invalid: 1
    });
  });
});
