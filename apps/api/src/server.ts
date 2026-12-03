import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MAX_INTERVAL_MINUTES,
  SUPPORTED_PLATFORMS,
  type LoginType,
  type PacingMode,
  type PlatformId
} from "@openstudy/core";
import type { FlashcardRating } from "@openstudy/tutor";
import { extractClientIp, type FreeTrialManager } from "./antiAlt.js";
import type { BookmarkletStore } from "./bookmarklet.js";
import {
  buildStudentOAuthUrl,
  createPkcePair,
  exchangeDiscordOAuthCode,
  exchangeStudentOAuthCode
} from "./oauthProviders.js";
import { createAppRuntime, type AppRuntime, type WebHomeworkJob } from "./runtime.js";
import {
  applySecurityHeaders,
  issueCsrfToken,
  parseCookies,
  validateHomeworkUrlAsync,
  verifyCsrf
} from "./security.js";

export type { WebHomeworkJob };

export interface ApiServerConfig {
  port: number;
  publicBaseUrl: string;
  sessionSecret?: string;
  credentialKey?: string;
  discordClientId?: string;
  discordClientSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  mcpApiKey?: string;
  webPublicDir?: string;
}

const VALID_PLATFORMS = new Set<string>(SUPPORTED_PLATFORMS.map((p) => p.id));

function clampStr(val: unknown, maxLen = 500): string {
  return typeof val === "string" ? val.trim().slice(0, maxLen) : "";
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) throw new Error("Request body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

class SlidingRateLimiter {
  private readonly hits = new Map<string, number[]>();

  allow(key: string, maxRequests = 60, windowMs = 60_000, now = Date.now()): boolean {
    if (this.hits.size > 5_000) {
      for (const [k, times] of this.hits.entries()) {
        if (times.every((t) => now - t >= windowMs)) this.hits.delete(k);
      }
    }
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length >= maxRequests) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
}

export function createApiServer(
  config: ApiServerConfig,
  deps?: {
    runtime?: AppRuntime;
    trialManager?: FreeTrialManager;
    bookmarklets?: BookmarkletStore;
    webJobExecutor?: (job: WebHomeworkJob) => Promise<void>;
    onTrialGranted?: (discordUserId: string, expiresAt: number) => Promise<void> | void;
  }
) {
  const runtime =
    deps?.runtime ??
    createAppRuntime({
      sessionSecret: config.sessionSecret,
      credentialKey: config.credentialKey
    });

  const {
    appConfig,
    signer,
    flashcardManager,
    revisionTeacher,
    paperGenerator,
    accountStore,
    scheduleManager,
    schoolDiscovery,
    jobQueue,
    billing
  } = runtime;

  const trialManager = deps?.trialManager ?? runtime.trialManager;
  const bookmarklets = deps?.bookmarklets ?? runtime.bookmarklets;
  const webJobExecutor = deps?.webJobExecutor ?? runtime.executeWebJob;

  const oauthStates = new Map<
    string,
    { provider: "google" | "microsoft" | "discord"; verifier: string; expiresAt: number }
  >();
  const webJobs = new Map<string, WebHomeworkJob>();
  const rateLimiter = new SlidingRateLimiter();
  const llmQuotaLimiter = new SlidingRateLimiter();
  const webDir = config.webPublicDir ?? path.resolve(process.cwd(), "apps/web/public");
  const isHttps = config.publicBaseUrl.startsWith("https://");
  const secureFlag = isHttps ? "; Secure" : "";

  const sendJson = (res: http.ServerResponse, status: number, payload: unknown) => {
    if (!res.headersSent) {
      res.writeHead(status, { "content-type": "application/json" });
    }
    res.end(JSON.stringify(payload));
  };

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(res);
      const url = new URL(req.url ?? "/", config.publicBaseUrl);
      const clientIp = req.socket.remoteAddress ?? "unknown";

      // Bookmarklet CORS preflight + POST from external study portals
      if (url.pathname.startsWith("/bm/") && url.pathname.endsWith("/submit")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "content-type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
      }

      if (
        (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) &&
        !rateLimiter.allow(clientIp, 100, 60_000)
      ) {
        return sendJson(res, 429, { error: "Too many requests. Please slow down." });
      }

      const cookies = parseCookies(req.headers.cookie);
      const session = signer.verify(cookies.openstudy_session);

      if (!cookies.openstudy_csrf && req.method === "GET") {
        const csrf = issueCsrfToken();
        res.setHeader("Set-Cookie", `openstudy_csrf=${csrf}; Path=/; SameSite=Lax${secureFlag}`);
      }

      if (url.pathname === "/health") {
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/api/me" && req.method === "GET") {
        return sendJson(res, 200, {
          authenticated: Boolean(session),
          session,
          config: {
            brandName: appConfig.brandName,
            premiumMode: appConfig.premiumMode,
            weeklyScheduleEnabled: appConfig.weeklyScheduleEnabled,
            mcpEnabled: appConfig.mcpEnabled,
            enabledPlatforms: appConfig.enabledPlatforms
          }
        });
      }

      if (url.pathname === "/api/schedules" && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        return sendJson(res, 200, { schedules: scheduleManager.listUserRules(session.userId) });
      }

      if (url.pathname === "/api/schedules" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = await readJsonBody(req).catch(() => null);
        const platform = clampStr(body?.platform, 40);
        const timeUtc = clampStr(body?.timeUtc, 10);
        if (!VALID_PLATFORMS.has(platform) || !timeUtc) {
          return sendJson(res, 400, { error: "Valid platform, dayOfWeek (0..6), and timeUtc (HH:MM) are required." });
        }
        let homeworkUrl: string | undefined;
        if (typeof body?.homeworkUrl === "string" && body.homeworkUrl.trim()) {
          const check = await validateHomeworkUrlAsync(clampStr(body.homeworkUrl, 1000));
          if (!check.ok) return sendJson(res, 400, { error: check.error });
          homeworkUrl = check.url.toString();
        }
        try {
          const rule = scheduleManager.createRule({
            userId: session.userId,
            platform: platform as PlatformId,
            homeworkUrl,
            dayOfWeek: Number(body?.dayOfWeek ?? 1),
            timeUtc,
            pacingMode: body?.pacingMode === "interval" ? "interval" : "instant",
            targetDurationMinutes: Math.min(Math.max(0, Number(body?.targetDurationMinutes ?? 30)), MAX_INTERVAL_MINUTES),
            enabled: true
          });
          return sendJson(res, 201, { schedule: rule });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid schedule." });
        }
      }

      if (url.pathname === "/api/tutor/revise" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        if (!billing.hasAccess(session.userId).allowed) {
          return sendJson(res, 402, { error: "Premium or active 14-day Free Trial required." });
        }
        if (!llmQuotaLimiter.allow(`llm:${session.userId}`, 15, 60 * 60_000)) {
          return sendJson(res, 429, { error: "Hourly AI study quota reached. Try again later." });
        }
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        try {
          const lesson = await revisionTeacher.teachImportantTopic({
            userId: session.userId,
            chosenTopic: clampStr(body.chosenTopic, 200) || undefined,
            chapterName: clampStr(body.chapterName, 200) || undefined,
            referenceUrl: clampStr(body.referenceUrl, 500) || undefined,
            gradeOrClass: clampStr(body.gradeOrClass, 60) || undefined
          });
          return sendJson(res, 200, lesson);
        } catch (err) {
          return sendJson(res, 503, { error: err instanceof Error ? err.message : "Add LLM API keys to .env first." });
        }
      }

      if (url.pathname === "/api/revision/chat" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        if (!billing.hasAccess(session.userId).allowed) {
          return sendJson(res, 402, { error: "Premium or active 14-day Free Trial required." });
        }
        if (!llmQuotaLimiter.allow(`llm:${session.userId}`, 30, 60 * 60_000)) {
          return sendJson(res, 429, { error: "Hourly AI study quota reached. Try again later." });
        }
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const topic = clampStr(body.topic, 120) || "General Revision";
        const question = clampStr(body.question, 800);
        if (!question) return sendJson(res, 400, { error: "question is required." });
        const history = Array.isArray(body.history)
          ? body.history
              .filter(
                (h): h is { role: "user" | "assistant"; content: string } =>
                  Boolean(
                    h &&
                      typeof h === "object" &&
                      ((h as { role?: unknown }).role === "user" || (h as { role?: unknown }).role === "assistant") &&
                      typeof (h as { content?: unknown }).content === "string"
                  )
              )
              .slice(-8)
          : undefined;
        try {
          const result = await revisionTeacher.askFollowUp({
            userId: session.userId,
            topic,
            question,
            history,
            gradeOrClass: clampStr(body.gradeOrClass, 60) || undefined
          });
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 503, { error: err instanceof Error ? err.message : "Add LLM API keys to .env first." });
        }
      }

      if (url.pathname === "/api/papers/generate" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        if (!billing.hasAccess(session.userId).allowed) {
          return sendJson(res, 402, { error: "Premium or active 14-day Free Trial required." });
        }
        if (!llmQuotaLimiter.allow(`llm:${session.userId}`, 15, 60 * 60_000)) {
          return sendJson(res, 429, { error: "Hourly AI study quota reached. Try again later." });
        }
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const chapters = clampStr(body.chapters, 400)
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 10);
        try {
          const opts = {
            userId: session.userId,
            subject: clampStr(body.subject, 80) || "Maths",
            gradeOrClass: clampStr(body.gradeOrClass, 60) || "Year 10",
            schoolName: clampStr(body.schoolName, 120) || undefined,
            chapters
          };
          const paper =
            body.paperMode === "sample"
              ? await paperGenerator.generateSampleExamPaper(opts)
              : await paperGenerator.generateSchoolPrepPaper(opts);
          return sendJson(res, 200, paper);
        } catch (err) {
          return sendJson(res, 503, { error: err instanceof Error ? err.message : "Add LLM API keys to .env first." });
        }
      }

      if (url.pathname === "/api/mcp" && req.method === "POST") {
        if (!appConfig.mcpEnabled) return sendJson(res, 404, { error: "MCP disabled in config.json." });
        const authHeader = req.headers.authorization ?? "";
        const expectedMcpKey = config.mcpApiKey ?? process.env.MCP_API_KEY;
        const expectedHeader = expectedMcpKey ? `Bearer ${expectedMcpKey}` : "";
        const hasValidKey =
          Boolean(expectedHeader) &&
          authHeader.length === expectedHeader.length &&
          crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expectedHeader));
        if (!session && !hasValidKey) {
          return sendJson(res, 401, { error: "MCP authentication required (Bearer token or session)." });
        }
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        if (body.method === "tools/list") {
          return sendJson(res, 200, {
            jsonrpc: "2.0",
            id: body.id ?? 1,
            result: {
              tools: [
                { name: "list_platforms", description: "List enabled homework platforms from config.json" },
                { name: "get_schedules", description: "List weekly homework schedules" }
              ]
            }
          });
        }
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: { brandName: appConfig.brandName, platforms: appConfig.enabledPlatforms }
        });
      }

      if (url.pathname === "/api/schools/search" && req.method === "GET") {
        const q = clampStr(url.searchParams.get("q"), 120);
        if (!q || q.length < 2) {
          return sendJson(res, 400, { error: "Query parameter q (min 2 chars) is required." });
        }
        const rawPlatform = clampStr(url.searchParams.get("platform"), 40) || "maths";
        const platform = (VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : "maths") as PlatformId;
        const matches = await schoolDiscovery.searchSchools(q, platform);
        return sendJson(res, 200, { matches });
      }

      if (url.pathname === "/api/flashcards" && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Sign in to view your profile flashcards." });
        const cards = flashcardManager.listUserCards(session.userId);
        const due = flashcardManager.getDueCards(session.userId);
        return sendJson(res, 200, { cards, dueCount: due.length });
      }

      if (url.pathname === "/api/flashcards/generate" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        if (!billing.hasAccess(session.userId).allowed) {
          return sendJson(res, 402, { error: "Premium or active 14-day Free Trial required." });
        }
        if (!llmQuotaLimiter.allow(`llm:${session.userId}`, 15, 60 * 60_000)) {
          return sendJson(res, 429, { error: "Hourly AI study quota reached. Try again later." });
        }
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const mode = clampStr(body.mode, 30) || (body.topic ? "new_topic" : "past_revision");
        const subject = clampStr(body.subject, 80) || "General";
        const topic = clampStr(body.topic, 200) || undefined;
        const count = Math.min(Math.max(Number(body.count ?? 4) || 4, 1), 12);

        let cards;
        if (mode === "homework" && Array.isArray(body.items)) {
          const items = body.items
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
            .slice(0, 12)
            .map((x) => ({
              subject: clampStr(x.subject, 80) || subject,
              topic: clampStr(x.topic, 120) || topic || "Homework Review",
              questionPrompt: clampStr(x.questionPrompt, 260),
              answer: clampStr(x.answer, 260) || undefined
            }));
          cards = await flashcardManager.generateFromHomework(session.userId, items, count);
        } else if (mode === "new_topic" && topic) {
          cards = await flashcardManager.generateFromNewTopic(session.userId, subject, topic, count);
        } else if (mode === "past_revision") {
          cards = await flashcardManager.generateFromPastRevisions(session.userId, count);
        } else {
          cards = await flashcardManager.generateForUser(session.userId, topic, count);
        }

        await runtime.persistAll().catch(() => undefined);
        return sendJson(res, 201, { cards, mode });
      }

      if (url.pathname === "/api/flashcards/review" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = await readJsonBody(req).catch(() => null);
        const cardId = clampStr(body?.cardId, 40);
        const rating = Number(body?.rating);
        if (!cardId || ![0, 1, 2, 3].includes(rating)) {
          return sendJson(res, 400, { error: "cardId and rating (0..3) are required." });
        }
        const updated = flashcardManager.reviewCard(session.userId, cardId, rating as FlashcardRating);
        if (!updated) return sendJson(res, 404, { error: "Flashcard not found." });
        return sendJson(res, 200, { card: updated });
      }

      if (url.pathname === "/api/accounts" && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        return sendJson(res, 200, { accounts: accountStore.listForUser(session.userId) });
      }

      if (url.pathname === "/api/accounts" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = await readJsonBody(req).catch(() => null);
        const platform = clampStr(body?.platform, 40);
        const emailOrUsername = clampStr(body?.emailOrUsername, 200);
        const password = clampStr(body?.password, 300);
        if (!VALID_PLATFORMS.has(platform) || !emailOrUsername || !password) {
          return sendJson(res, 400, { error: "Valid platform, emailOrUsername, and password are required." });
        }
        const loginType = (
          ["normal", "google", "microsoft"].includes(String(body?.loginType)) ? body?.loginType : "normal"
        ) as LoginType;
        try {
          const saved = accountStore.save({
            userId: session.userId,
            platform: platform as PlatformId,
            schoolName: clampStr(body?.schoolName, 120) || undefined,
            emailOrUsername,
            password,
            loginType
          });
          return sendJson(res, 201, {
            id: saved.id,
            platform: saved.platform,
            schoolName: saved.schoolName,
            loginType: saved.loginType,
            maskedEmail: saved.maskedEmail
          });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : "Could not save account." });
        }
      }

      if (url.pathname === "/api/homework/pending" && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Authentication required. Sign in first." });
        return sendJson(res, 200, { items: runtime.getPendingHomework(session.userId) });
      }

      if (url.pathname === "/api/homework/scan" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required. Sign in first." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const rawPlatform = clampStr(body.platform, 40);
        const platform = rawPlatform && VALID_PLATFORMS.has(rawPlatform) ? (rawPlatform as PlatformId) : undefined;
        try {
          const items = await runtime.scanPendingHomework(session.userId, platform);
          return sendJson(res, 200, { items });
        } catch (err) {
          return sendJson(res, 500, { error: err instanceof Error ? err.message : "Failed to scan school portal." });
        }
      }

      if (url.pathname === "/api/homework/submit" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required. Sign in first." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });

        const body = await readJsonBody(req).catch(() => null);
        const platform = clampStr(body?.platform, 40) || "auto";
        if (platform !== "auto" && !VALID_PLATFORMS.has(platform)) {
          return sendJson(res, 400, { error: "Unsupported platform." });
        }

        const rawUrl = clampStr(body?.homeworkUrl, 1000);
        if (!rawUrl && platform === "auto") {
          return sendJson(res, 400, { error: "homeworkUrl or a specific platform is required." });
        }

        let validatedUrl = "";
        if (rawUrl) {
          const urlCheck = await validateHomeworkUrlAsync(rawUrl);
          if (!urlCheck.ok) return sendJson(res, 400, { error: urlCheck.error });
          validatedUrl = urlCheck.url.toString();
        }

        const pacingMode: PacingMode =
          body?.pacingMode === "interval"
            ? "interval"
            : body?.pacingMode === "fake_time"
              ? "fake_time"
              : "instant";
        const needsMinutes = pacingMode === "interval" || pacingMode === "fake_time";
        const targetDurationMinutes = needsMinutes ? Number(body?.targetDurationMinutes ?? 30) : 0;
        if (
          needsMinutes &&
          (!Number.isFinite(targetDurationMinutes) ||
            targetDurationMinutes < 1 ||
            targetDurationMinutes > MAX_INTERVAL_MINUTES)
        ) {
          return sendJson(res, 400, { error: `targetDurationMinutes must be 1..${MAX_INTERVAL_MINUTES}.` });
        }

        const jobId = crypto.randomUUID().slice(0, 12);
        const resolvedPlatform = (platform === "auto" ? "maths" : platform) as PlatformId;
        const enqueued = jobQueue.enqueue({
          jobId,
          userId: session.userId,
          homeworkUrl: validatedUrl || undefined,
          platform: resolvedPlatform,
          pacingMode,
          targetDurationMinutes
        });
        if (!enqueued.ok) {
          return sendJson(res, 409, { error: enqueued.reason, activeJobId: enqueued.activeJobId });
        }

        const workerId = `api-worker-${process.pid}`;
        jobQueue.acquireLease(workerId);

        const job: WebHomeworkJob = {
          jobId,
          userId: session.userId,
          homeworkUrl: validatedUrl,
          platform,
          pacingMode,
          targetDurationMinutes,
          status: "running"
        };
        webJobs.set(job.jobId, job);

        void webJobExecutor(job)
          .then(async () => {
            job.status = "completed";
            jobQueue.complete(job.jobId, workerId, "Completed");
            await runtime.persistAll().catch(() => undefined);
          })
          .catch(async (err) => {
            const msg = err instanceof Error ? err.message : "Execution failed";
            job.status = "failed";
            job.detail = msg;
            jobQueue.fail(job.jobId, workerId, msg);
            await runtime.persistAll().catch(() => undefined);
          });

        return sendJson(res, 201, job);
      }

      if (url.pathname.startsWith("/api/homework/status/") && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const jobId = url.pathname.replace("/api/homework/status/", "");
        const job = webJobs.get(jobId) ?? jobQueue.getJob(jobId);
        if (!job || job.userId !== session.userId) return sendJson(res, 404, { error: "Job not found." });
        return sendJson(res, 200, job);
      }

      // OAuth Start (Google, Microsoft, Discord) with PKCE + HttpOnly state cookie
      if (
        (url.pathname === "/auth/google/start" ||
          url.pathname === "/auth/microsoft/start" ||
          url.pathname === "/auth/discord/start") &&
        req.method === "GET"
      ) {
        const provider = url.pathname.includes("google")
          ? "google"
          : url.pathname.includes("microsoft")
            ? "microsoft"
            : "discord";
        const state = crypto.randomBytes(24).toString("base64url");
        const pkce = createPkcePair();
        oauthStates.set(state, {
          provider,
          verifier: pkce.verifier,
          expiresAt: Date.now() + 10 * 60 * 1000
        });
        const redirectUrl = buildStudentOAuthUrl(provider, state, config, pkce.challenge);
        if (!redirectUrl) {
          res.writeHead(501, { "content-type": "text/plain" });
          res.end(`${provider} OAuth is not configured in .env yet.`);
          return;
        }
        res.writeHead(302, {
          Location: redirectUrl,
          "Set-Cookie": `openstudy_oauth_state=${state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag}`
        });
        res.end();
        return;
      }

      if (
        (url.pathname === "/auth/google/callback" || url.pathname === "/auth/microsoft/callback") &&
        req.method === "GET"
      ) {
        const provider = url.pathname.includes("google") ? "google" : "microsoft";
        const state = url.searchParams.get("state") ?? "";
        const code = url.searchParams.get("code") ?? "";
        const pending = oauthStates.get(state);
        oauthStates.delete(state);

        if (
          !pending ||
          pending.provider !== provider ||
          cookies.openstudy_oauth_state !== state ||
          Date.now() >= pending.expiresAt ||
          !code
        ) {
          res.writeHead(400, { "content-type": "text/plain" });
          res.end("Invalid or expired OAuth state.");
          return;
        }

        const profile = await exchangeStudentOAuthCode(provider, code, config, pending.verifier);
        if (!profile) {
          res.writeHead(401, { "content-type": "text/plain" });
          res.end("OAuth verification failed.");
          return;
        }

        const token = signer.sign({
          userId: `${provider}:${profile.id}`,
          email: profile.email,
          role: "user",
          provider,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000
        });
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": `openstudy_session=${token}; Path=/; HttpOnly; SameSite=Lax${secureFlag}`
        });
        res.end();
        return;
      }

      if (url.pathname === "/auth/discord/callback" && req.method === "GET") {
        const state = url.searchParams.get("state") ?? "";
        const code = url.searchParams.get("code") ?? "";
        const pending = oauthStates.get(state);
        oauthStates.delete(state);

        if (
          !pending ||
          pending.provider !== "discord" ||
          cookies.openstudy_oauth_state !== state ||
          Date.now() >= pending.expiresAt ||
          !code
        ) {
          res.writeHead(400, { "content-type": "text/plain" });
          res.end("Invalid or expired OAuth verification session.");
          return;
        }

        const discordUser = await exchangeDiscordOAuthCode(code, config, pending.verifier);
        if (!discordUser) {
          res.writeHead(401, { "content-type": "text/plain" });
          res.end("Discord OAuth verification failed.");
          return;
        }

        const unifiedUserId = `discord:${discordUser.id}`;
        const result = await trialManager.claimTrial(unifiedUserId, clientIp);
        if (!result.allowed || !result.trial) {
          res.writeHead(403, { "content-type": "text/plain" });
          res.end(result.reason ?? "Free trial denied.");
          return;
        }

        if (deps?.onTrialGranted) {
          await deps.onTrialGranted(discordUser.id, result.trial.expiresAt);
        }
        await runtime.persistAll().catch(() => undefined);

        const token = signer.sign({
          userId: unifiedUserId,
          role: "user",
          provider: "discord",
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000
        });
        res.writeHead(200, {
          "content-type": "text/plain",
          "Set-Cookie": `openstudy_session=${token}; Path=/; HttpOnly; SameSite=Lax${secureFlag}`
        });
        res.end("Verified! Your 14-day free trial is now active. You can return to Discord.");
        return;
      }

      if (url.pathname.startsWith("/bm/") && url.pathname.endsWith("/submit") && req.method === "POST") {
        const code = url.pathname.slice(4, -"/submit".length);
        const body = await readJsonBody(req).catch(() => null);
        if (!body || typeof body.origin !== "string") {
          return sendJson(res, 400, { error: "Invalid bookmarklet payload." });
        }
        const ok = bookmarklets.submitCapture(code, JSON.stringify(body));
        if (!ok) return sendJson(res, 410, { error: "Bookmarklet expired or already used." });
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname.startsWith("/bm/") && req.method === "GET") {
        const code = url.pathname.slice(4);
        const bmSession = bookmarklets.getActive(code);
        if (!bmSession) {
          res.writeHead(410, { "content-type": "application/javascript" });
          res.end("alert('Bookmarklet expired or already used. Please request a new one in Discord.');");
          return;
        }
        const postUrl = `${config.publicBaseUrl.replace(/\/$/, "")}/bm/${code}/submit`;
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(
          `(()=>{const s={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&/token|auth|session|jwt|user/i.test(k))s[k]=localStorage.getItem(k);}fetch(${JSON.stringify(postUrl)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({origin:location.origin,cookie:document.cookie,storage:s})}).then(()=>alert('Session linked! Return to Discord.'));})();`
        );
        return;
      }

      const staticFile =
        url.pathname === "/styles.css"
          ? "styles.css"
          : url.pathname === "/app.js"
            ? "app.js"
            : url.pathname === "/" ||
                url.pathname === "/login" ||
                url.pathname === "/dashboard" ||
                url.pathname === "/flashcards"
              ? "index.html"
              : null;
      if (staticFile && req.method === "GET") {
        const fullPath = path.join(webDir, staticFile);
        if (fs.existsSync(fullPath)) {
          const mime = staticFile.endsWith(".css")
            ? "text/css"
            : staticFile.endsWith(".js")
              ? "application/javascript"
              : "text/html";
          res.writeHead(200, { "content-type": `${mime}; charset=utf-8` });
          res.end(fs.readFileSync(fullPath));
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      console.error("API request error:", err);
      sendJson(res, 500, { error: "Internal server error" });
    }
  });

  return { server, runtime, trialManager, bookmarklets, signer, flashcardManager };
}
