import crypto from "node:crypto";
import type { LoginType, PlatformId } from "@openstudy/core";
import type { CredentialVault } from "./vault.js";

export const MAX_ACCOUNTS_PER_PLATFORM = 25;

export interface SavedStudentAccount {
  id: string;
  userId: string;
  platform: PlatformId;
  schoolName?: string;
  loginType: LoginType;
  maskedEmail: string;
  encryptedCredentials: string;
  createdAt: number;
}

export interface SaveAccountInput {
  userId: string;
  platform: PlatformId;
  schoolName?: string;
  emailOrUsername: string;
  password: string;
  loginType: LoginType;
}

export function maskEmail(raw: string): string {
  const trimmed = raw.trim();
  const at = trimmed.indexOf("@");
  if (at <= 1) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(at)}`;
}

export class EncryptedAccountStore {
  private readonly accounts = new Map<string, SavedStudentAccount>();

  constructor(private readonly vault: CredentialVault) {}

  save(input: SaveAccountInput): SavedStudentAccount {
    const existingForPlatform = this.listForUser(input.userId).filter(
      (a) => a.platform === input.platform
    );
    if (existingForPlatform.length >= MAX_ACCOUNTS_PER_PLATFORM) {
      throw new Error(`Maximum ${MAX_ACCOUNTS_PER_PLATFORM} saved accounts reached for ${input.platform}.`);
    }

    const id = crypto.randomUUID().slice(0, 12);
    const aad = `${input.userId}|${input.platform}`;
    const encryptedCredentials = this.vault.encrypt(
      JSON.stringify({
        emailOrUsername: input.emailOrUsername,
        password: input.password
      }),
      aad
    );

    const record: SavedStudentAccount = {
      id,
      userId: input.userId,
      platform: input.platform,
      schoolName: input.schoolName,
      loginType: input.loginType,
      maskedEmail: maskEmail(input.emailOrUsername),
      encryptedCredentials,
      createdAt: Date.now()
    };

    this.accounts.set(id, record);
    return record;
  }

  listForUser(userId: string): Array<Omit<SavedStudentAccount, "encryptedCredentials">> {
    return [...this.accounts.values()]
      .filter((a) => a.userId === userId)
      .map(({ encryptedCredentials: _hidden, ...safe }) => safe);
  }

  /**
   * Decrypts credentials strictly in memory for the worker right before login.
   */
  decryptForWorker(
    userId: string,
    accountId: string
  ): {
    platform: PlatformId;
    schoolName?: string;
    loginType: LoginType;
    emailOrUsername: string;
    password: string;
  } | null {
    const rec = this.accounts.get(accountId);
    if (!rec || rec.userId !== userId) return null;
    const aad = `${userId}|${rec.platform}`;
    const parsed = JSON.parse(this.vault.decrypt(rec.encryptedCredentials, aad)) as {
      emailOrUsername: string;
      password: string;
    };
    return {
      platform: rec.platform,
      schoolName: rec.schoolName,
      loginType: rec.loginType,
      emailOrUsername: parsed.emailOrUsername,
      password: parsed.password
    };
  }

  exportState(): SavedStudentAccount[] {
    return [...this.accounts.values()];
  }

  loadState(items: SavedStudentAccount[]): void {
    this.accounts.clear();
    for (const item of items) this.accounts.set(item.id, item);
  }
}
