import crypto from "node:crypto";
import type { PlatformId } from "@openstudy/core";
import type { CredentialVault } from "./vault.js";

export const BOOKMARKLET_TTL_MS = 5 * 60 * 1000;

export interface BookmarkletSession {
  code: string;
  discordUserId: string;
  platform: PlatformId;
  createdAt: number;
  expiresAt: number;
  encryptedPayload?: string;
  consumedAt?: number;
}

export class BookmarkletStore {
  private readonly sessions = new Map<string, BookmarkletSession>();
  private readonly latestCodeByUser = new Map<string, string>();

  constructor(private readonly vault?: CredentialVault) {}

  create(discordUserId: string, platform: PlatformId, baseUrl: string, now = Date.now()) {
    this.sweepExpired(now);
    const code = crypto.randomBytes(16).toString("hex"); // 128-bit unguessable token
    const session: BookmarkletSession = {
      code,
      discordUserId,
      platform,
      createdAt: now,
      expiresAt: now + BOOKMARKLET_TTL_MS
    };
    this.sessions.set(code, session);
    this.latestCodeByUser.set(discordUserId, code);
    const cleanBase = baseUrl.replace(/\/$/, "");
    return {
      session,
      scriptText: `xjavascript:import('${cleanBase}/bm/${code}')`
    };
  }

  getLatestCodeForUser(discordUserId: string): string | null {
    return this.latestCodeByUser.get(discordUserId) ?? null;
  }

  getActive(code: string, now = Date.now()): BookmarkletSession | null {
    this.sweepExpired(now);
    const s = this.sessions.get(code);
    if (!s || s.consumedAt || now >= s.expiresAt) return null;
    return s;
  }

  sweepExpired(now = Date.now()): number {
    let removed = 0;
    for (const [code, s] of this.sessions.entries()) {
      if (now >= s.expiresAt) {
        this.sessions.delete(code);
        if (this.latestCodeByUser.get(s.discordUserId) === code) {
          this.latestCodeByUser.delete(s.discordUserId);
        }
        removed++;
      }
    }
    return removed;
  }

  submitCapture(code: string, rawPayload: string, now = Date.now()): boolean {
    const s = this.getActive(code, now);
    if (!s) return false;
    const aad = `${s.discordUserId}|${s.platform}`;
    s.encryptedPayload = this.vault ? this.vault.encrypt(rawPayload, aad) : rawPayload;
    s.consumedAt = now; // Single-use
    return true;
  }

  consumeDecryptedPayload(code: string, discordUserId: string, now = Date.now()): string | null {
    const s = this.sessions.get(code);
    if (!s || s.discordUserId !== discordUserId || !s.encryptedPayload || now >= s.expiresAt) {
      return null;
    }
    const aad = `${s.discordUserId}|${s.platform}`;
    return this.vault ? this.vault.decrypt(s.encryptedPayload, aad) : s.encryptedPayload;
  }
}
