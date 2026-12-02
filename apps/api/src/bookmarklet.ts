import crypto from "node:crypto";
import type { PlatformId } from "@senai/core";

export const BOOKMARKLET_TTL_MS = 5 * 60 * 1000;

export interface BookmarkletSession {
  code: string;
  discordUserId: string;
  platform: PlatformId;
  createdAt: number;
  expiresAt: number;
  capturedPayload?: string;
  consumedAt?: number;
}

export class BookmarkletStore {
  private readonly sessions = new Map<string, BookmarkletSession>();

  create(discordUserId: string, platform: PlatformId, baseUrl: string, now = Date.now()) {
    const code = crypto.randomBytes(3).toString("hex");
    const session: BookmarkletSession = {
      code,
      discordUserId,
      platform,
      createdAt: now,
      expiresAt: now + BOOKMARKLET_TTL_MS
    };
    this.sessions.set(code, session);
    const cleanBase = baseUrl.replace(/\/$/, "");
    return {
      session,
      scriptText: `xjavascript:import('${cleanBase}/bm/${code}')`
    };
  }

  getActive(code: string, now = Date.now()): BookmarkletSession | null {
    const s = this.sessions.get(code);
    if (!s || now >= s.expiresAt) return null;
    return s;
  }

  submitCapture(code: string, encryptedOrRawPayload: string, now = Date.now()): boolean {
    const s = this.getActive(code, now);
    if (!s) return false;
    s.capturedPayload = encryptedOrRawPayload;
    s.consumedAt = now;
    return true;
  }
}
