import fs from "node:fs";
import path from "node:path";
import { MongoClient, type Db } from "mongodb";
import type { GeneratedQuestionPaper, GuildConfig, HomeworkAttemptRecord } from "@openstudy/core";

export interface StudyDatabase {
  saveAttempt(record: HomeworkAttemptRecord): Promise<void>;
  listAttempts(userId: string): Promise<HomeworkAttemptRecord[]>;
  savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void>;
  listPapers(userId: string): Promise<GeneratedQuestionPaper[]>;
  saveGuildConfig(cfg: GuildConfig): Promise<void>;
  getGuildConfig(guildId: string): Promise<GuildConfig | null>;
  setState<T>(key: string, value: T): Promise<void>;
  getState<T>(key: string): Promise<T | null>;
}

export class MemoryStudyDatabase implements StudyDatabase {
  protected attempts: HomeworkAttemptRecord[] = [];
  protected papers = new Map<string, GeneratedQuestionPaper[]>();
  protected guilds = new Map<string, GuildConfig>();
  protected state = new Map<string, unknown>();

  async saveAttempt(record: HomeworkAttemptRecord): Promise<void> {
    this.attempts.push(record);
  }

  async listAttempts(userId: string): Promise<HomeworkAttemptRecord[]> {
    return this.attempts.filter((a) => a.userId === userId);
  }

  async savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void> {
    const list = this.papers.get(userId) ?? [];
    list.push(paper);
    this.papers.set(userId, list);
  }

  async listPapers(userId: string): Promise<GeneratedQuestionPaper[]> {
    return this.papers.get(userId) ?? [];
  }

  async saveGuildConfig(cfg: GuildConfig): Promise<void> {
    this.guilds.set(cfg.guildId, cfg);
  }

  async getGuildConfig(guildId: string): Promise<GuildConfig | null> {
    return this.guilds.get(guildId) ?? null;
  }

  async setState<T>(key: string, value: T): Promise<void> {
    this.state.set(key, value);
  }

  async getState<T>(key: string): Promise<T | null> {
    return (this.state.get(key) as T | undefined) ?? null;
  }
}

/**
 * Zero-dependency disk-backed JSON database so state survives restarts
 * even when Supabase or MongoDB are not configured.
 */
export class JsonFileStudyDatabase extends MemoryStudyDatabase {
  constructor(private readonly filePath: string) {
    super();
    const loadFrom = (targetPath: string) => {
      const raw = JSON.parse(fs.readFileSync(targetPath, "utf8")) as {
        attempts?: HomeworkAttemptRecord[];
        papers?: Record<string, GeneratedQuestionPaper[]>;
        guilds?: Record<string, GuildConfig>;
        state?: Record<string, unknown>;
      };
      if (Array.isArray(raw.attempts)) this.attempts = raw.attempts;
      if (raw.papers) this.papers = new Map(Object.entries(raw.papers));
      if (raw.guilds) this.guilds = new Map(Object.entries(raw.guilds));
      if (raw.state) this.state = new Map(Object.entries(raw.state));
    };

    if (fs.existsSync(this.filePath)) {
      try {
        loadFrom(this.filePath);
      } catch (err) {
        const bakPath = `${this.filePath}.bak`;
        if (fs.existsSync(bakPath)) {
          console.warn(`Primary DB corrupt (${this.filePath}), recovering from .bak`);
          loadFrom(bakPath);
        } else {
          throw new Error(
            `Corrupt database file ${this.filePath} and no .bak recovery file found: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    const bakPath = `${this.filePath}.bak`;
    const serialized = JSON.stringify(
      {
        attempts: this.attempts,
        papers: Object.fromEntries(this.papers),
        guilds: Object.fromEntries(this.guilds),
        state: Object.fromEntries(this.state)
      },
      null,
      2
    );

    const fd = fs.openSync(tmpPath, "w");
    try {
      fs.writeSync(fd, serialized, 0, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    if (fs.existsSync(this.filePath)) {
      fs.copyFileSync(this.filePath, bakPath);
    }
    fs.renameSync(tmpPath, this.filePath);
  }

  override async saveAttempt(record: HomeworkAttemptRecord): Promise<void> {
    await super.saveAttempt(record);
    this.flush();
  }

  override async savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void> {
    await super.savePaper(userId, paper);
    this.flush();
  }

  override async saveGuildConfig(cfg: GuildConfig): Promise<void> {
    await super.saveGuildConfig(cfg);
    this.flush();
  }

  override async setState<T>(key: string, value: T): Promise<void> {
    await super.setState(key, value);
    this.flush();
  }
}

/**
 * Supabase PostgREST adapter (uses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY).
 */
export class SupabaseStudyDatabase implements StudyDatabase {
  private readonly baseUrl: string;

  constructor(
    supabaseUrl: string,
    private readonly serviceRoleKey: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.baseUrl = `${supabaseUrl.replace(/\/$/, "")}/rest/v1`;
  }

  private async request<T>(table: string, init: RequestInit & { query?: string }): Promise<T> {
    const url = `${this.baseUrl}/${table}${init.query ? `?${init.query}` : ""}`;
    const res = await this.fetchImpl(url, {
      ...init,
      headers: {
        apikey: this.serviceRoleKey,
        authorization: `Bearer ${this.serviceRoleKey}`,
        "content-type": "application/json",
        ...(init.headers ?? {})
      }
    });
    if (!res.ok) {
      throw new Error(`Supabase ${table} error: HTTP ${res.status}`);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  async saveAttempt(record: HomeworkAttemptRecord): Promise<void> {
    await this.request("homework_attempts", { method: "POST", body: JSON.stringify(record) });
  }

  async listAttempts(userId: string): Promise<HomeworkAttemptRecord[]> {
    return this.request<HomeworkAttemptRecord[]>("homework_attempts", {
      method: "GET",
      query: `userId=eq.${encodeURIComponent(userId)}&order=timestamp.desc`
    });
  }

  async savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void> {
    await this.request("generated_papers", {
      method: "POST",
      body: JSON.stringify({ userId, ...paper })
    });
  }

  async listPapers(userId: string): Promise<GeneratedQuestionPaper[]> {
    return this.request<GeneratedQuestionPaper[]>("generated_papers", {
      method: "GET",
      query: `userId=eq.${encodeURIComponent(userId)}&order=generatedAt.desc`
    });
  }

  async saveGuildConfig(cfg: GuildConfig): Promise<void> {
    await this.request("guild_configs", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify(cfg)
    });
  }

  async getGuildConfig(guildId: string): Promise<GuildConfig | null> {
    const rows = await this.request<GuildConfig[]>("guild_configs", {
      method: "GET",
      query: `guildId=eq.${encodeURIComponent(guildId)}&limit=1`
    });
    return rows[0] ?? null;
  }

  async setState<T>(key: string, value: T): Promise<void> {
    await this.request("app_state", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ key, value })
    });
  }

  async getState<T>(key: string): Promise<T | null> {
    const rows = await this.request<Array<{ key: string; value: T }>>("app_state", {
      method: "GET",
      query: `key=eq.${encodeURIComponent(key)}&limit=1`
    });
    return rows[0]?.value ?? null;
  }
}

/**
 * MongoDB adapter (uses MONGODB_URI + MONGODB_DB_NAME).
 */
export class MongoStudyDatabase implements StudyDatabase {
  private client: MongoClient;
  private db: Db | null = null;

  constructor(
    uri: string,
    private readonly dbName = "openstudy"
  ) {
    this.client = new MongoClient(uri);
  }

  private async getDb(): Promise<Db> {
    if (!this.db) {
      await this.client.connect();
      this.db = this.client.db(this.dbName);
    }
    return this.db;
  }

  async close(): Promise<void> {
    await this.client.close();
    this.db = null;
  }

  async saveAttempt(record: HomeworkAttemptRecord): Promise<void> {
    const db = await this.getDb();
    await db.collection<HomeworkAttemptRecord>("homework_attempts").insertOne({ ...record });
  }

  async listAttempts(userId: string): Promise<HomeworkAttemptRecord[]> {
    const db = await this.getDb();
    return db
      .collection<HomeworkAttemptRecord>("homework_attempts")
      .find({ userId })
      .sort({ timestamp: -1 })
      .toArray();
  }

  async savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void> {
    const db = await this.getDb();
    await db.collection("generated_papers").insertOne({ userId, ...paper });
  }

  async listPapers(userId: string): Promise<GeneratedQuestionPaper[]> {
    const db = await this.getDb();
    return db
      .collection<GeneratedQuestionPaper & { userId: string }>("generated_papers")
      .find({ userId })
      .sort({ generatedAt: -1 })
      .toArray();
  }

  async saveGuildConfig(cfg: GuildConfig): Promise<void> {
    const db = await this.getDb();
    await db
      .collection<GuildConfig>("guild_configs")
      .updateOne({ guildId: cfg.guildId }, { $set: cfg }, { upsert: true });
  }

  async getGuildConfig(guildId: string): Promise<GuildConfig | null> {
    const db = await this.getDb();
    return db.collection<GuildConfig>("guild_configs").findOne({ guildId });
  }

  async setState<T>(key: string, value: T): Promise<void> {
    const db = await this.getDb();
    await db.collection("app_state").updateOne({ key }, { $set: { key, value } }, { upsert: true });
  }

  async getState<T>(key: string): Promise<T | null> {
    const db = await this.getDb();
    const doc = await db.collection<{ key: string; value: T }>("app_state").findOne({ key });
    return doc?.value ?? null;
  }
}

export function createDatabaseFromEnv(env = process.env): StudyDatabase {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseStudyDatabase(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  }
  if (env.MONGODB_URI) {
    return new MongoStudyDatabase(env.MONGODB_URI, env.MONGODB_DB_NAME ?? "openstudy");
  }
  if (env.OPENSTUDY_DB_MODE === "memory") {
    return new MemoryStudyDatabase();
  }
  return new JsonFileStudyDatabase(env.OPENSTUDY_DB_PATH ?? "./data/openstudy-db.json");
}
