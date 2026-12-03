import type { PlatformId } from "@openstudy/core";
import type { CredentialVault } from "./vault.js";

export interface EncryptedSessionRecord {
  userId: string;
  platform: PlatformId;
  encryptedStorageState: string;
  updatedAt: number;
  expiresAt: number;
}

/**
 * Stores Playwright storageState (including HttpOnly cookies and localStorage)
 * encrypted with AES-256-GCM bound to (userId, platform) so repeat logins are sub-second.
 */
export class EncryptedSessionCache {
  private readonly records = new Map<string, EncryptedSessionRecord>();

  constructor(
    private readonly vault: CredentialVault,
    private readonly ttlMs = 7 * 24 * 3600_000
  ) {}

  private key(userId: string, platform: PlatformId): string {
    return `${userId}::${platform}`;
  }

  saveSession(userId: string, platform: PlatformId, storageStateJson: string, now = Date.now()): void {
    const aad = `session|${userId}|${platform}`;
    this.records.set(this.key(userId, platform), {
      userId,
      platform,
      encryptedStorageState: this.vault.encrypt(storageStateJson, aad),
      updatedAt: now,
      expiresAt: now + this.ttlMs
    });
  }

  loadSession(userId: string, platform: PlatformId, now = Date.now()): string | null {
    const k = this.key(userId, platform);
    const rec = this.records.get(k);
    if (!rec) return null;
    if (rec.expiresAt <= now) {
      this.records.delete(k);
      return null;
    }
    try {
      return this.vault.decrypt(rec.encryptedStorageState, `session|${userId}|${platform}`);
    } catch {
      this.records.delete(k);
      return null;
    }
  }

  clearSession(userId: string, platform: PlatformId): void {
    this.records.delete(this.key(userId, platform));
  }

  exportState(): EncryptedSessionRecord[] {
    return Array.from(this.records.values());
  }

  loadState(list: EncryptedSessionRecord[]): void {
    this.records.clear();
    for (const rec of list) {
      this.records.set(this.key(rec.userId, rec.platform), rec);
    }
  }
}
