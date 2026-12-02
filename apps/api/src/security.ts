import crypto from "node:crypto";
import dns from "node:dns/promises";
import type http from "node:http";
import net from "node:net";

export interface SessionPayload {
  userId: string;
  email?: string;
  role: "user" | "staff" | "admin";
  provider: "discord" | "google" | "microsoft" | "local";
  exp: number;
}

export function applySecurityHeaders(res: http.ServerResponse): void {
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join("; ")
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

export class SessionSigner {
  private readonly secret: Buffer;

  constructor(secret: string) {
    if (!secret || secret.length < 32 || secret.includes("replace-with")) {
      throw new Error("SESSION_SECRET must be at least 32 characters and not a placeholder.");
    }
    this.secret = crypto.createHash("sha256").update(secret).digest();
  }

  sign(payload: SessionPayload): string {
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto.createHmac("sha256", this.secret).update(body).digest("base64url");
    return `${body}.${sig}`;
  }

  verify(token: string | undefined, now = Date.now()): SessionPayload | null {
    if (!token) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;

    const expectedSig = crypto.createHmac("sha256", this.secret).update(body).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    try {
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
      if (!parsed.userId || typeof parsed.exp !== "number" || now >= parsed.exp) return null;
      return parsed;
    } catch {
      return null;
    }
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function issueCsrfToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function verifyCsrf(cookieToken: string | undefined, headerToken: string | undefined): boolean {
  if (!cookieToken || !headerToken) return false;
  const a = Buffer.from(cookieToken);
  const b = Buffer.from(headerToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i;

/**
 * SSRF-safe validation for user-supplied homework URLs.
 * Allows only public http/https URLs.
 */
export function validateHomeworkUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http and https URLs are allowed." };
  }
  if (PRIVATE_HOST_RE.test(parsed.hostname) || parsed.hostname.endsWith(".local")) {
    return { ok: false, error: "Private or local network URLs are blocked." };
  }
  return { ok: true, url: parsed };
}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === undefined || b === undefined) return true;
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower.startsWith("::ffff:")) {
      return isPrivateIp(lower.slice(7));
    }
    return (
      lower === "::1" ||
      lower === "::" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      /^fe[89ab][0-9a-f]?:/i.test(lower) ||
      lower.startsWith("ff")
    );
  }
  return true;
}

/**
 * DNS-resolved SSRF guard: resolves hostname and rejects private/loopback/link-local IPs.
 */
export async function validateHomeworkUrlAsync(
  rawUrl: string
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const basic = validateHomeworkUrl(rawUrl);
  if (!basic.ok) return basic;
  if (net.isIP(basic.url.hostname)) {
    return isPrivateIp(basic.url.hostname)
      ? { ok: false, error: "Private IP targets are blocked." }
      : basic;
  }
  try {
    const records = await dns.lookup(basic.url.hostname, { all: true });
    if (records.some((r) => isPrivateIp(r.address))) {
      return { ok: false, error: "Target hostname resolves to a private network IP." };
    }
    return basic;
  } catch {
    return { ok: false, error: "Could not resolve target hostname." };
  }
}
