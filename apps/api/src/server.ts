import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadAppConfig, MAX_INTERVAL_MINUTES, type LoginType, type PacingMode, type PlatformId } from "@openstudy/core";
import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import {
  FlashcardManager,
  PerformanceStore,
  QuestionPaperGenerator,
  RevisionTeacher,
  type FlashcardRating
} from "@openstudy/tutor";
import { WeeklyScheduleManager } from "@openstudy/worker";
import { EncryptedAccountStore } from "./accountStore.js";
import { extractClientIp, FreeTrialManager } from "./antiAlt.js";
import { BookmarkletStore } from "./bookmarklet.js";
import {
  buildStudentOAuthUrl,
  createPkcePair,
  exchangeDiscordOAuthCode,
  exchangeStudentOAuthCode
} from "./oauthProviders.js";
import {
  applySecurityHeaders,
  issueCsrfToken,
  parseCookies,
  SessionSigner,
  validateHomeworkUrl,
  verifyCsrf
} from "./security.js";
import { CredentialVault } from "./vault.js";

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
  webPublicDir?: string;
}

export interface WebHomeworkJob {
  jobId: string;
  userId: string;
  homeworkUrl: string;
  platform: string;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  status: "queued" | "running" | "completed" | "failed";
  detail?: string;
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
    trialManager?: FreeTrialManager;
    bookmarklets?: BookmarkletStore;
    webJobExecutor?: (job: WebHomeworkJob) => Promise<void>;
    onTrialGranted?: (discordUserId: string, expiresAt: number) => Promise<void> | void;
  }
) {
  const sessionSecret = config.sessionSecret ?? process.env.SESSION_SECRET ?? "";
  const credentialKey = config.credentialKey ?? process.env.CREDENTIAL_ENCRYPTION_KEY ?? "";
  const signer = new SessionSigner(sessionSecret);
  const vault = new CredentialVault(credentialKey);

  const trialManager = deps?.trialManager ?? new FreeTrialManager();
  const bookmarklets = deps?.bookmarklets ?? new BookmarkletStore(vault);
  const accountStore = new EncryptedAccountStore(vault);
  const perfStore = new PerformanceStore();
  const keyPool = new KeyPool();
  if (process.env.NVIDIA_API_KEYS) keyPool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
  if (process.env.GEMINI_API_KEYS) keyPool.importFromText("gemini", process.env.GEMINI_API_KEYS);
  if (process.env.GROQ_API_KEYS) keyPool.importFromText("groq", process.env.GROQ_API_KEYS);
  if (process.env.OPENAI_API_KEYS) keyPool.importFromText("openai", process.env.OPENAI_API_KEYS);

  const fleetClient = new FleetClient(keyPool);
  const appConfig = loadAppConfig();
  const flashcardManager = new FlashcardManager(perfStore, fleetClient);
  const revisionTeacher = new RevisionTeacher(fleetClient, perfStore);
  const paperGenerator = new QuestionPaperGenerator(fleetClient, perfStore);
  const scheduleManager = new WeeklyScheduleManager();
  const oauthStates = new Map<
    string,
    { provider: "google" | "microsoft" | "discord"; verifier: string; expiresAt: number }
  >();
  const webJobs = new Map<string, WebHomeworkJob>();
  const rateLimiter = new SlidingRateLimiter();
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
      const clientIp = extractClientIp(req.headers, req.socket.remoteAddress);

      if (
        (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) &&
        !rateLimiter.allow(clientIp || "unknown", 100, 60_000)
      ) {
        sendJson(res, 429, { error: "Too many requests. Please slow down." });
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      const session = signer.verify(cookies.openstudy_session);

      if (!cookies.openstudy_csrf && req.method === "GET") {
        const csrf = issueCsrfToken();
        res.setHeader("Set-Cookie", `openstudy_csrf=${csrf}; Path=/; SameSite=Lax${secureFlag}`);
      }

      if (url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (url.pathname === "/api/me" && req.method === "GET") {
        sendJson(res, 200, {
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
        return;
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
        if (!body || typeof body.platform !== "string" || typeof body.timeUtc !== "string") {
          return sendJson(res, 400, { error: "platform, dayOfWeek (0..6), and timeUtc (HH:MM) are required." });
        }
        try {
          const rule = scheduleManager.createRule({
            userId: session.userId,
            platform: body.platform as PlatformId,
            homeworkUrl: typeof body.homeworkUrl === "string" ? body.homeworkUrl : undefined,
            dayOfWeek: Number(body.dayOfWeek ?? 1),
            timeUtc: body.timeUtc,
            pacingMode: body.pacingMode === "interval" ? "interval" : "instant",
            targetDurationMinutes: Number(body.targetDurationMinutes ?? 30),
            enabled: true
          });
          return sendJson(res, 201, { schedule: rule });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid schedule." });
        }
      }

      if (url.pathname === "/api/tutor/revise" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        try {
          const lesson = await revisionTeacher.teachImportantTopic({
            userId: session.userId,
            chosenTopic: typeof body.chosenTopic === "string" ? body.chosenTopic : undefined,
            chapterName: typeof body.chapterName === "string" ? body.chapterName : undefined,
            referenceUrl: typeof body.referenceUrl === "string" ? body.referenceUrl : undefined,
            gradeOrClass: typeof body.gradeOrClass === "string" ? body.gradeOrClass : undefined
          });
          return sendJson(res, 200, lesson);
        } catch (err) {
          return sendJson(res, 503, { error: err instanceof Error ? err.message : "Add LLM API keys to .env first." });
        }
      }

      if (url.pathname === "/api/papers/generate" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const chapters =
          typeof body.chapters === "string"
            ? body.chapters.split(",").map((c) => c.trim()).filter(Boolean)
            : [];
        try {
          const opts = {
            userId: session.userId,
            subject: typeof body.subject === "string" ? body.subject : "Maths",
            gradeOrClass: typeof body.gradeOrClass === "string" ? body.gradeOrClass : "Year 10",
            schoolName: typeof body.schoolName === "string" ? body.schoolName : undefined,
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

      if (url.pathname === "/api/flashcards" && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Sign in to view your profile flashcards." });
        const cards = flashcardManager.listUserCards(session.userId);
        const due = flashcardManager.getDueCards(session.userId);
        return sendJson(res, 200, { cards, dueCount: due.length });
      }

      if (url.pathname === "/api/flashcards/generate" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        const topic = typeof body.topic === "string" ? body.topic : undefined;
        const cards = await flashcardManager.generateForUser(session.userId, topic);
        return sendJson(res, 201, { cards });
      }

      if (url.pathname === "/api/flashcards/review" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });
        const body = await readJsonBody(req).catch(() => null);
        const cardId = typeof body?.cardId === "string" ? body.cardId : "";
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
        if (
          !body ||
          typeof body.platform !== "string" ||
          typeof body.emailOrUsername !== "string" ||
          typeof body.password !== "string"
        ) {
          return sendJson(res, 400, { error: "platform, emailOrUsername, and password are required." });
        }
        const loginType = (
          ["normal", "google", "microsoft"].includes(String(body.loginType)) ? body.loginType : "normal"
        ) as LoginType;
        try {
          const saved = accountStore.save({
            userId: session.userId,
            platform: body.platform as PlatformId,
            schoolName: typeof body.schoolName === "string" ? body.schoolName.trim() || undefined : undefined,
            emailOrUsername: body.emailOrUsername,
            password: body.password,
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

      if (url.pathname === "/api/homework/submit" && req.method === "POST") {
        if (!session) return sendJson(res, 401, { error: "Authentication required. Sign in first." });
        const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
        if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) return sendJson(res, 403, { error: "Invalid CSRF token." });

        const body = await readJsonBody(req).catch(() => null);
        if (!body || typeof body.homeworkUrl !== "string") {
          return sendJson(res, 400, { error: "homeworkUrl is required." });
        }
        const urlCheck = validateHomeworkUrl(body.homeworkUrl);
        if (!urlCheck.ok) return sendJson(res, 400, { error: urlCheck.error });

        const pacingMode: PacingMode = body.pacingMode === "interval" ? "interval" : "instant";
        const targetDurationMinutes =
          pacingMode === "interval" ? Number(body.targetDurationMinutes ?? 30) : 0;
        if (
          pacingMode === "interval" &&
          (!Number.isFinite(targetDurationMinutes) ||
            targetDurationMinutes < 1 ||
            targetDurationMinutes > MAX_INTERVAL_MINUTES)
        ) {
          return sendJson(res, 400, { error: `targetDurationMinutes must be 1..${MAX_INTERVAL_MINUTES}.` });
        }

        const job: WebHomeworkJob = {
          jobId: crypto.randomUUID().slice(0, 12),
          userId: session.userId,
          homeworkUrl: urlCheck.url.toString(),
          platform: typeof body.platform === "string" ? body.platform : "auto",
          pacingMode,
          targetDurationMinutes,
          status: "queued"
        };
        webJobs.set(job.jobId, job);

        if (deps?.webJobExecutor) {
          job.status = "running";
          void deps
            .webJobExecutor(job)
            .then(() => {
              job.status = "completed";
            })
            .catch((err) => {
              job.status = "failed";
              job.detail = err instanceof Error ? err.message : "Execution failed";
            });
        }

        return sendJson(res, 201, job);
      }

      if (url.pathname.startsWith("/api/homework/status/") && req.method === "GET") {
        if (!session) return sendJson(res, 401, { error: "Authentication required." });
        const jobId = url.pathname.replace("/api/homework/status/", "");
        const job = webJobs.get(jobId);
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

      // OAuth Callback (Google, Microsoft)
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

      // Discord OAuth2 Callback -> Verified Discord ID from /users/@me (never trusts ?uid=) -> 14-day Free Trial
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

        const result = await trialManager.claimTrial(discordUser.id, clientIp);
        if (!result.allowed || !result.trial) {
          res.writeHead(403, { "content-type": "text/plain" });
          res.end(result.reason ?? "Free trial denied.");
          return;
        }

        if (deps?.onTrialGranted) {
          await deps.onTrialGranted(discordUser.id, result.trial.expiresAt);
        }

        const token = signer.sign({
          userId: `discord:${discordUser.id}`,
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

      // Bookmarklet capture submit (single-use, encrypted at rest)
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

      // Bookmarklet loader script (5-minute TTL, single-use)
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
          `fetch(${JSON.stringify(postUrl)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({origin:location.origin,storage:Object.assign({},localStorage)})}).then(()=>alert('Session linked! Return to Discord.'));`
        );
        return;
      }

      // Serve static web UI files cleanly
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

  return { server, trialManager, bookmarklets, signer, flashcardManager };
}
