import { MongoClient, type Db } from "mongodb";
import type { GeneratedQuestionPaper, GuildConfig, HomeworkAttemptRecord } from "@openstudy/core";

export interface StudyDatabase {
  saveAttempt(record: HomeworkAttemptRecord): Promise<void>;
  listAttempts(userId: string): Promise<HomeworkAttemptRecord[]>;
  savePaper(userId: string, paper: GeneratedQuestionPaper): Promise<void>;
  listPapers(userId: string): Promise<GeneratedQuestionPaper[]>;
  saveGuildConfig(cfg: GuildConfig): Promise<void>;
  getGuildConfig(guildId: string): Promise<GuildConfig | null>;
}

export class MemoryStudyDatabase implements StudyDatabase {
  private readonly attempts: HomeworkAttemptRecord[] = [];
  private readonly papers = new Map<string, GeneratedQuestionPaper[]>();
  private readonly guilds = new Map<string, GuildConfig>();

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
}

export function createDatabaseFromEnv(env = process.env): StudyDatabase {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseStudyDatabase(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  }
  if (env.MONGODB_URI) {
    return new MongoStudyDatabase(env.MONGODB_URI, env.MONGODB_DB_NAME ?? "openstudy");
  }
  return new MemoryStudyDatabase();
}
