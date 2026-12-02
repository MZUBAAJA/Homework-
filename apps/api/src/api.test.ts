import { describe, expect, it } from "vitest";
import { EncryptedAccountStore } from "./accountStore.js";
import { FREE_TRIAL_DAYS, FreeTrialManager } from "./antiAlt.js";
import { BillingManager } from "./billing.js";
import { createApiServer } from "./server.js";
import { BookmarkletStore } from "./bookmarklet.js";
import { buildStudentOAuthUrl } from "./oauthProviders.js";
import { issueCsrfToken, isPrivateIp, SessionSigner, validateHomeworkUrl, verifyCsrf } from "./security.js";
import { CredentialVault } from "./vault.js";

describe("CredentialVault", () => {
  it("encrypts and decrypts credentials with salted scrypt + AES-256-GCM (v1) + AAD binding", () => {
    expect(() => new CredentialVault("short")).toThrow();
    expect(() => new CredentialVault("replace-with-32-char-random-secret-here")).toThrow();

    const vault = new CredentialVault("a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7");
    const enc1 = vault.encrypt("studentPassword123!", "u1|maths");
    const enc2 = vault.encrypt("studentPassword123!", "u1|maths");
    expect(enc1.startsWith("v1.")).toBe(true);
    expect(enc1).not.toBe(enc2); // random salt + IV per record
    expect(enc1).not.toContain("studentPassword123");
    expect(vault.decrypt(enc1, "u1|maths")).toBe("studentPassword123!");
    expect(vault.decrypt(enc2, "u1|maths")).toBe("studentPassword123!");
    expect(() => vault.decrypt(enc1, "u2|maths")).toThrow(); // AAD swap rejected
  });
});

describe("FreeTrialManager (Anti-Alt & VPN Block)", () => {
  it("blocks VPNs/hosting, allows residential/mobile ISP, blocks alts on same IP, and grants 14 days", async () => {
    const mgr = new FreeTrialManager(async (ip) => {
      if (ip === "1.1.1.1") {
        return { ip, isVpnOrProxy: true, isHostingOrDatacenter: false, isMobileOrResidentialIsp: false };
      }
      return { ip, isVpnOrProxy: false, isHostingOrDatacenter: false, isMobileOrResidentialIsp: true, isp: "BT" };
    });

    const vpnAttempt = await mgr.claimTrial("user-1", "1.1.1.1", 10_000);
    expect(vpnAttempt.allowed).toBe(false);
    expect(vpnAttempt.reason).toContain("VPN");

    const okAttempt = await mgr.claimTrial("user-1", "86.10.20.30", 10_000);
    expect(okAttempt.allowed).toBe(true);
    expect(okAttempt.trial?.expiresAt).toBe(10_000 + FREE_TRIAL_DAYS * 86_400_000);

    const altAttempt = await mgr.claimTrial("user-2-alt", "86.10.20.30", 20_000);
    expect(altAttempt.allowed).toBe(false);
    expect(altAttempt.reason).toContain("Alt detection");
  });
});

describe("BookmarkletStore", () => {
  it("creates 5-minute TTL bookmarklet and expires cleanly", () => {
    const store = new BookmarkletStore();
    const { session, scriptText } = store.create("u1", "bedrock", "https://example.com", 1_000);
    expect(scriptText).toContain(`xjavascript:import('https://example.com/bm/${session.code}')`);
    expect(store.getActive(session.code, 2_000)).not.toBeNull();
    expect(store.getActive(session.code, 1_000 + 5 * 60 * 1000)).toBeNull();
  });
});

describe("Zero-Trust Security & Student OAuth", () => {
  it("signs/verifies HttpOnly session tokens, checks CSRF, and blocks SSRF URLs", () => {
    const signer = new SessionSigner("test-session-secret-1234567890abcdef");
    const token = signer.sign({
      userId: "google:student@school.ac.uk",
      email: "student@school.ac.uk",
      role: "user",
      provider: "google",
      exp: Date.now() + 60_000
    });
    expect(signer.verify(token)?.email).toBe("student@school.ac.uk");
    expect(signer.verify(`${token}tampered`)).toBeNull();

    const csrf = issueCsrfToken();
    expect(verifyCsrf(csrf, csrf)).toBe(true);
    expect(verifyCsrf(csrf, "wrong")).toBe(false);

    expect(validateHomeworkUrl("http://127.0.0.1:8080/admin").ok).toBe(false);
    expect(validateHomeworkUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateHomeworkUrl("https://www.sparxmaths.uk/student").ok).toBe(true);
    expect(isPrivateIp("10.0.0.5")).toBe(true);
    expect(isPrivateIp("100.64.0.1")).toBe(true);
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIp("169.254.169.254")).toBe(true);
    expect(isPrivateIp("::1")).toBe(true);
    expect(isPrivateIp("8.8.8.8")).toBe(false);
  });

  it("builds Google and Microsoft student OAuth URLs", () => {
    const g = buildStudentOAuthUrl("google", "st1", {
      publicBaseUrl: "https://study.example.com",
      googleClientId: "g-cid"
    });
    const ms = buildStudentOAuthUrl("microsoft", "st2", {
      publicBaseUrl: "https://study.example.com",
      microsoftClientId: "m-cid"
    });
    expect(g).toContain("accounts.google.com");
    expect(ms).toContain("login.microsoftonline.com");
  });
});

describe("EncryptedAccountStore", () => {
  it("encrypts student email/password at rest, masks email in listings, and decrypts only for worker", () => {
    const vault = new CredentialVault("test-vault-secret-1234567890abcdefgh");
    const store = new EncryptedAccountStore(vault);
    const saved = store.save({
      userId: "u1",
      platform: "maths",
      schoolName: "Lake Road Academy",
      emailOrUsername: "alex.student@gmail.com",
      password: "RealStudentPassword!",
      loginType: "google"
    });

    const list = store.listForUser("u1");
    expect(list.length).toBe(1);
    expect(list[0]?.maskedEmail).toBe("al***@gmail.com");
    expect(JSON.stringify(list)).not.toContain("RealStudentPassword!");

    const decrypted = store.decryptForWorker("u1", saved.id);
    expect(decrypted?.password).toBe("RealStudentPassword!");
    expect(decrypted?.schoolName).toBe("Lake Road Academy");
  });
});

describe("BillingManager (Free vs Paywall + Licence Keys)", () => {
  it("supports free mode, paywall lock, trial access, and licence key redemption", async () => {
    const freeMgr = new BillingManager({
      mode: "free",
      enabledMethods: ["ticket"],
      priceLabel: "Free"
    });
    expect(freeMgr.hasAccess("anyone")).toEqual({ allowed: true, reason: "free_mode" });

    const payMgr = new BillingManager({
      mode: "paywall",
      enabledMethods: ["stripe", "crypto", "upi", "ticket"],
      priceLabel: "£10 once"
    });
    expect(payMgr.hasAccess("u1")).toEqual({ allowed: false, reason: "locked" });

    const key = payMgr.generateLicenceKey();
    expect(payMgr.redeemLicenceKey("u1", key)).toBe(true);
    expect(payMgr.hasAccess("u1")).toEqual({ allowed: true, reason: "premium" });
    expect(payMgr.redeemLicenceKey("u2", key)).toBe(false); // single-use
  });
});

describe("API Server Security Smoke Check", () => {
  it("serves /health and /api/me with CSP/XSS security headers, enforces MCP auth & bookmarklet CORS", async () => {
    const { server, bookmarklets } = createApiServer({
      port: 0,
      publicBaseUrl: "http://127.0.0.1",
      sessionSecret: "smoke-test-session-secret-32-chars-min",
      credentialKey: "smoke-test-vault-secret-32-chars-min!",
      mcpApiKey: "mcp-secret-token-123"
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      expect(health.headers.get("x-frame-options")).toBe("DENY");
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      expect(health.headers.get("content-security-policy")).toContain("default-src 'self'");

      const me = (await (await fetch(`http://127.0.0.1:${port}/api/me`)).json()) as {
        config: { brandName: string; mcpEnabled: boolean; enabledPlatforms: string[] };
      };
      expect(me.config.brandName).toBe("OpenStudy");
      expect(me.config.mcpEnabled).toBe(true);
      expect(me.config.enabledPlatforms.length).toBeGreaterThanOrEqual(13);

      // MCP rejects unauthenticated calls
      const unauthMcp = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      });
      expect(unauthMcp.status).toBe(401);

      const mcp = (await (
        await fetch(`http://127.0.0.1:${port}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer mcp-secret-token-123"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        })
      ).json()) as { result: { tools: Array<{ name: string }> } };
      expect(mcp.result.tools.map((t) => t.name)).toContain("list_platforms");

      // Bookmarklet CORS preflight + single-use submit
      const { session } = bookmarklets.create("discord:u1", "century", `http://127.0.0.1:${port}`);
      expect(bookmarklets.getLatestCodeForUser("discord:u1")).toBe(session.code);
      const optRes = await fetch(`http://127.0.0.1:${port}/bm/${session.code}/submit`, { method: "OPTIONS" });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

      const sub1 = await fetch(`http://127.0.0.1:${port}/bm/${session.code}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "https://app.century.tech", storage: { token: "abc" } })
      });
      expect(sub1.status).toBe(200);

      const sub2 = await fetch(`http://127.0.0.1:${port}/bm/${session.code}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "https://app.century.tech" })
      });
      expect(sub2.status).toBe(410); // single-use enforced

      const unauth = await fetch(`http://127.0.0.1:${port}/api/homework/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ homeworkUrl: "https://www.sparxmaths.uk" })
      });
      expect(unauth.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
