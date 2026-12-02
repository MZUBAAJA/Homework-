import { describe, expect, it } from "vitest";
import { FleetClient, FleetExhaustedError } from "./fleetClient.js";
import { KeyPool } from "./keyPool.js";

describe("FleetClient", () => {
  it("rotates to next key in pool on 429 and falls back to next ranked provider when exhausted", async () => {
    const pool = new KeyPool({ defaultCooldownMs: 30_000 });
    const oai1 = pool.addKey("openai", "sk-oai-1")!;
    const oai2 = pool.addKey("openai", "sk-oai-2")!;
    const nv1 = pool.addKey("nvidia", "nvapi-1")!;

    let now = 500_000;
    const calls: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      calls.push(`${url}::${auth}`);

      // Both OpenAI keys hit 429; NVIDIA succeeds
      if (url.includes("openai.com")) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "20" }
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "x = 4" } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const client = new FleetClient(pool, { fetchImpl: mockFetch, now: () => now });
    const res = await client.generate({
      task: "reasoning_math",
      messages: [{ role: "user", content: "Solve 2x = 8" }]
    });

    expect(res.text).toBe("x = 4");
    expect(res.provider).toBe("nvidia");
    expect(res.keyId).toBe(nv1.id);
    expect(res.attempts).toBe(3); // oai1 (429) -> oai2 (429) -> nv1 (200)

    // Both OpenAI keys remain in the pool in rate_limited state until reset
    expect(pool.getById(oai1.id)?.status).toBe("rate_limited");
    expect(pool.getById(oai2.id)?.status).toBe("rate_limited");
    expect(calls.length).toBe(3);

    // Advance time past 20s reset -> OpenAI keys automatically become active again
    now += 21_000;
    expect(pool.getStats(now).openai.active).toBe(2);
  });

  it("supports Gemini native REST endpoint and throws FleetExhaustedError when empty", async () => {
    const emptyPool = new KeyPool();
    const emptyClient = new FleetClient(emptyPool);
    await expect(
      emptyClient.generate({ task: "fast_mcq", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(FleetExhaustedError);

    const gemPool = new KeyPool();
    gemPool.addKey("gemini", "AIza-test-1");
    const gemClient = new FleetClient(gemPool, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Option B" }] } }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });

    const res = await gemClient.generate({
      task: "vision_ocr",
      messages: [{ role: "user", content: "Read this" }]
    });
    expect(res.provider).toBe("gemini");
    expect(res.text).toBe("Option B");
  });
});
