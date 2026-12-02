import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_INTERVAL_MINUTES, type LoginType, type PacingMode, type PlatformId } from "@senai/core";
import { FleetClient, KeyPool } from "@senai/token-fleet";
import { FlashcardManager, PerformanceStore, type FlashcardRating } from "@senai/tutor";
import { EncryptedAccountStore } from "./accountStore.js";
import { extractClientIp, FreeTrialManager } from "./antiAlt.js";
import { BookmarkletStore } from "./bookmarklet.js";
import { CredentialVault } from "./vault.js";
import {
  buildStudentOAuthUrl,
  exchangeStudentOAuthCode,
  type StudentOAuthProvider
} from "./oauthProviders.js";
import {
  applySecurityHeaders,
  issueCsrfToken,
  parseCookies,
  SessionSigner,
  validateHomeworkUrl,
  verifyCsrf
} from "./security.js";

export interface ApiServerConfig {
  port: number;
  publicBaseUrl: string;
  sessionSecret?: string;
  discordClientId?: string;
  discordClientSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  webPublicDir?: string;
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

export function createApiServer(
  config: ApiServerConfig,
  deps?: {
    trialManager?: FreeTrialManager;
    bookmarklets?: BookmarkletStore;
    onTrialGranted?: (discordUserId: string, expiresAt: number) => Promise<void> | void;
  }
) {
  const trialManager = deps?.trialManager ?? new FreeTrialManager();
  const bookmarklets = deps?.bookmarklets ?? new BookmarkletStore();
  const signer = new SessionSigner(
    config.sessionSecret ?? process.env.SESSION_SECRET ?? "dev-openstudy-session-secret-change-me"
  );
  const vault = new CredentialVault(
    process.env.CREDENTIAL_ENCRYPTION_KEY ?? "dev-openstudy-vault-secret-change-me"
  );
  const accountStore = new EncryptedAccountStore(vault);
  const perfStore = new PerformanceStore();
  const keyPool = new KeyPool();
  if (process.env.NVIDIA_API_KEYS) keyPool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
  if (process.env.GEMINI_API_KEYS) keyPool.importFromText("gemini", process.env.GEMINI_API_KEYS);
  if (process.env.GROQ_API_KEYS) keyPool.importFromText("groq", process.env.GROQ_API_KEYS);
  if (process.env.OPENAI_API_KEYS) keyPool.importFromText("openai", process.env.OPENAI_API_KEYS);
  const flashcardManager = new FlashcardManager(perfStore, new FleetClient(keyPool));
  const oauthStates = new Map<string, { discordUserId?: string; provider: string; expiresAt: number }>();
  const webJobs: Array<Record<string, unknown>> = [];
  const webDir = config.webPublicDir ?? path.resolve(process.cwd(), "apps/web/public");

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);
    const url = new URL(req.url ?? "/", config.publicBaseUrl);
    const cookies = parseCookies(req.headers.cookie);
    const session = signer.verify(cookies.openstudy_session);

    if (!cookies.openstudy_csrf && req.method === "GET") {
      const csrf = issueCsrfToken();
      res.setHeader("Set-Cookie", `openstudy_csrf=${csrf}; Path=/; SameSite=Lax`);
    }

    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === "/api/me" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ authenticated: Boolean(session), session }));
      return;
    }

    if (url.pathname === "/api/flashcards" && req.method === "GET") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Sign in to view your profile flashcards." }));
        return;
      }
      const cards = flashcardManager.listUserCards(session.userId);
      const due = flashcardManager.getDueCards(session.userId);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ cards, dueCount: due.length }));
      return;
    }

    if (url.pathname === "/api/flashcards/generate" && req.method === "POST") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Authentication required." }));
        return;
      }
      const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
      if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid CSRF token." }));
        return;
      }
      const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
      const topic = typeof body.topic === "string" ? body.topic : undefined;
      const cards = await flashcardManager.generateForUser(session.userId, topic);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ cards }));
      return;
    }

    if (url.pathname === "/api/flashcards/review" && req.method === "POST") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Authentication required." }));
        return;
      }
      const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
      if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid CSRF token." }));
        return;
      }
      const body = await readJsonBody(req).catch(() => null);
      const cardId = typeof body?.cardId === "string" ? body.cardId : "";
      const rating = Number(body?.rating);
      if (!cardId || ![0, 1, 2, 3].includes(rating)) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "cardId and rating (0..3) are required." }));
        return;
      }
      const updated = flashcardManager.reviewCard(session.userId, cardId, rating as FlashcardRating);
      if (!updated) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Flashcard not found." }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ card: updated }));
      return;
    }

    if (url.pathname === "/api/accounts" && req.method === "GET") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Authentication required." }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ accounts: accountStore.listForUser(session.userId) }));
      return;
    }

    if (url.pathname === "/api/accounts" && req.method === "POST") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Authentication required." }));
        return;
      }
      const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
      if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid CSRF token." }));
        return;
      }
      const body = await readJsonBody(req).catch(() => null);
      if (
        !body ||
        typeof body.platform !== "string" ||
        typeof body.emailOrUsername !== "string" ||
        typeof body.password !== "string"
      ) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "platform, emailOrUsername, and password are required." }));
        return;
      }
      const loginType = (
        ["normal", "google", "microsoft"].includes(String(body.loginType)) ? body.loginType : "normal"
      ) as LoginType;
      const saved = accountStore.save({
        userId: session.userId,
        platform: body.platform as PlatformId,
        schoolName: typeof body.schoolName === "string" ? body.schoolName.trim() || undefined : undefined,
        emailOrUsername: body.emailOrUsername,
        password: body.password,
        loginType
      });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: saved.id,
          platform: saved.platform,
          schoolName: saved.schoolName,
          loginType: saved.loginType,
          maskedEmail: saved.maskedEmail
        })
      );
      return;
    }

    // Zero-trust, CSRF-checked, SSRF-validated homework URL submission
    if (url.pathname === "/api/homework/submit" && req.method === "POST") {
      if (!session) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Authentication required. Sign in first." }));
        return;
      }
      const headerCsrf = typeof req.headers["x-csrf-token"] === "string" ? req.headers["x-csrf-token"] : undefined;
      if (!verifyCsrf(cookies.openstudy_csrf, headerCsrf)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid CSRF token." }));
        return;
      }

      const body = await readJsonBody(req).catch(() => null);
      if (!body || typeof body.homeworkUrl !== "string") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "homeworkUrl is required." }));
        return;
      }

      const urlCheck = validateHomeworkUrl(body.homeworkUrl);
      if (!urlCheck.ok) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: urlCheck.error }));
        return;
      }

      const pacingMode: PacingMode = body.pacingMode === "interval" ? "interval" : "instant";
      const targetDurationMinutes =
        pacingMode === "interval" ? Number(body.targetDurationMinutes ?? 30) : 0;
      if (
        pacingMode === "interval" &&
        (!Number.isFinite(targetDurationMinutes) ||
          targetDurationMinutes < 1 ||
          targetDurationMinutes > MAX_INTERVAL_MINUTES)
      ) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `targetDurationMinutes must be 1..${MAX_INTERVAL_MINUTES}.` }));
        return;
      }

      const job = {
        jobId: crypto.randomUUID().slice(0, 8),
        userId: session.userId, // Always derived from verified server session, never client body!
        homeworkUrl: urlCheck.url.toString(),
        platform: typeof body.platform === "string" ? body.platform : "auto",
        pacingMode,
        targetDurationMinutes
      };
      webJobs.push(job);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify(job));
      return;
    }

    // Student Google / Microsoft OAuth start
    if (
      (url.pathname === "/auth/google/start" || url.pathname === "/auth/microsoft/start") &&
      req.method === "GET"
    ) {
      const provider: StudentOAuthProvider = url.pathname.includes("google") ? "google" : "microsoft";
      const state = crypto.randomBytes(16).toString("hex");
      oauthStates.set(state, { provider, expiresAt: Date.now() + 10 * 60 * 1000 });
      const redirectUrl = buildStudentOAuthUrl(provider, state, config);
      if (!redirectUrl) {
        res.writeHead(501, { "content-type": "text/plain" });
        res.end(`${provider} OAuth is not configured in .env yet.`);
        return;
      }
      res.writeHead(302, { Location: redirectUrl });
      res.end();
      return;
    }

    // Student Google / Microsoft OAuth callback -> sets signed HttpOnly session cookie
    if (
      (url.pathname === "/auth/google/callback" || url.pathname === "/auth/microsoft/callback") &&
      req.method === "GET"
    ) {
      const provider: StudentOAuthProvider = url.pathname.includes("google") ? "google" : "microsoft";
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      const pending = oauthStates.get(state);
      oauthStates.delete(state);

      if (!pending || pending.provider !== provider || Date.now() >= pending.expiresAt || !code) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("Invalid or expired OAuth state.");
        return;
      }

      const profile = await exchangeStudentOAuthCode(provider, code, config);
      if (!profile) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("OAuth verification failed.");
        return;
      }

      const token = signer.sign({
        userId: `${provider}:${profile.email}`,
        email: profile.email,
        role: "user",
        provider,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000
      });
      res.writeHead(302, {
        Location: "/",
        "Set-Cookie": `openstudy_session=${token}; Path=/; HttpOnly; SameSite=Lax`
      });
      res.end();
      return;
    }

    // One-time bookmarklet loader script (5-minute TTL)
    if (url.pathname.startsWith("/bm/") && req.method === "GET") {
      const code = url.pathname.slice(4);
      const bmSession = bookmarklets.getActive(code);
      if (!bmSession) {
        res.writeHead(410, { "content-type": "application/javascript" });
        res.end("alert('Bookmarklet expired. Please request a new one in Discord.');");
        return;
      }
      const postUrl = `${config.publicBaseUrl.replace(/\/$/, "")}/bm/${code}/submit`;
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end(
        `fetch(${JSON.stringify(postUrl)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({origin:location.origin,cookie:document.cookie})}).then(()=>alert('Session linked! Return to Discord.'));`
      );
      return;
    }

    // Discord OAuth2 verification for /freetrial
    if (url.pathname === "/auth/discord/start" && req.method === "GET") {
      const discordUserId = url.searchParams.get("uid") ?? "web-user";
      if (!config.discordClientId) {
        res.writeHead(501, { "content-type": "text/plain" });
        res.end("DISCORD_CLIENT_ID is not configured in .env yet.");
        return;
      }
      const state = crypto.randomBytes(16).toString("hex");
      oauthStates.set(state, { discordUserId, provider: "discord", expiresAt: Date.now() + 10 * 60 * 1000 });
      const redirectUri = `${config.publicBaseUrl.replace(/\/$/, "")}/auth/discord/callback`;
      const authUrl =
        `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(config.discordClientId)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=identify&state=${state}`;
      res.writeHead(302, { Location: authUrl });
      res.end();
      return;
    }

    if (url.pathname === "/auth/discord/callback" && req.method === "GET") {
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      const pending = oauthStates.get(state);
      oauthStates.delete(state);

      if (!pending || pending.provider !== "discord" || Date.now() >= pending.expiresAt || !code) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("Invalid or expired OAuth verification session.");
        return;
      }

      const clientIp = extractClientIp(req.headers, req.socket.remoteAddress);
      const result = await trialManager.claimTrial(pending.discordUserId ?? "unknown", clientIp);
      if (!result.allowed || !result.trial) {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end(result.reason ?? "Free trial denied.");
        return;
      }

      if (deps?.onTrialGranted) {
        await deps.onTrialGranted(pending.discordUserId ?? "unknown", result.trial.expiresAt);
      }

      res.writeHead(200, { "content-type": "text/plain" });
      res.end("Verified! Your 14-day free trial is now active. You can return to Discord.");
      return;
    }

    // Serve static web UI files cleanly (prevent path traversal)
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

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  return { server, trialManager, bookmarklets, signer };
}
