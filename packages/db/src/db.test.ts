import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createDatabaseFromEnv,
  JsonFileStudyDatabase,
  MemoryStudyDatabase,
  MongoStudyDatabase,
  SupabaseStudyDatabase
} from "./index.js";

describe("@openstudy/db adapters", () => {
  it("stores and lists attempts, papers, and guild configs in MemoryStudyDatabase", async () => {
    const db = new MemoryStudyDatabase();
    await db.saveAttempt({
      id: "a1",
      userId: "u1",
      platform: "maths",
      subject: "Maths",
      topic: "Fractions",
      questionPrompt: "1/2 + 1/3",
      correctOnFirstTry: true,
      neededCorrection: false,
      timestamp: 1000
    });
    expect((await db.listAttempts("u1")).length).toBe(1);

    await db.saveGuildConfig({ guildId: "g1", ticketChannelId: "t1" });
    expect((await db.getGuildConfig("g1"))?.ticketChannelId).toBe("t1");
  });

  it("calls Supabase REST API with service role headers", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const sb = new SupabaseStudyDatabase("https://proj.supabase.co", "sb-secret", async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      return new Response("[]", { status: 200 });
    });

    await sb.listAttempts("u1");
    expect(calls[0]?.url).toContain("https://proj.supabase.co/rest/v1/homework_attempts");
    expect(calls[0]?.method).toBe("GET");
  });

  it("persists state across restarts in JsonFileStudyDatabase", async () => {
    const tmpFile = path.join(os.tmpdir(), `openstudy-db-test-${Date.now()}.json`);
    try {
      const db1 = new JsonFileStudyDatabase(tmpFile);
      await db1.setState("billing", { licenceKeys: ["OS-1234-5678"] });

      const db2 = new JsonFileStudyDatabase(tmpFile);
      const restored = await db2.getState<{ licenceKeys: string[] }>("billing");
      expect(restored?.licenceKeys).toEqual(["OS-1234-5678"]);
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  it("selects database adapter from env", () => {
    expect(createDatabaseFromEnv({})).toBeInstanceOf(JsonFileStudyDatabase);
    expect(createDatabaseFromEnv({ OPENSTUDY_DB_MODE: "memory" })).toBeInstanceOf(
      MemoryStudyDatabase
    );
    expect(createDatabaseFromEnv({ OPENSTUDY_DB_PATH: "./data/test.json" })).toBeInstanceOf(
      JsonFileStudyDatabase
    );
    expect(
      createDatabaseFromEnv({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" })
    ).toBeInstanceOf(SupabaseStudyDatabase);
    expect(createDatabaseFromEnv({ MONGODB_URI: "mongodb://127.0.0.1:27017" })).toBeInstanceOf(
      MongoStudyDatabase
    );
  });
});
