import crypto from "node:crypto";

export const FREE_TRIAL_DAYS = 14;
export const FREE_TRIAL_MS = FREE_TRIAL_DAYS * 24 * 60 * 60 * 1000;

export interface IpReputation {
  ip: string;
  isVpnOrProxy: boolean;
  isHostingOrDatacenter: boolean;
  isMobileOrResidentialIsp: boolean;
  isp?: string;
}

export type IpLookupFn = (ip: string) => Promise<IpReputation>;

export interface TrialRecord {
  discordUserId: string;
  ipHash: string;
  grantedAt: number;
  expiresAt: number;
  isp?: string;
}

export interface TrialClaimResult {
  allowed: boolean;
  reason?: string;
  trial?: TrialRecord;
}

/**
 * Default IP reputation checker using ip-api.com fields (proxy, hosting, mobile).
 * Allows residential Wi-Fi and mobile ISP data; blocks VPN/proxy/hosting.
 */
export async function defaultIpLookup(ip: string): Promise<IpReputation> {
  const url = `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,isp,org,proxy,hosting,mobile`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`IP lookup failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    status?: string;
    isp?: string;
    proxy?: boolean;
    hosting?: boolean;
    mobile?: boolean;
  };
  const isVpnOrProxy = Boolean(data.proxy);
  const isHostingOrDatacenter = Boolean(data.hosting);
  return {
    ip,
    isVpnOrProxy,
    isHostingOrDatacenter,
    isMobileOrResidentialIsp: !isVpnOrProxy && !isHostingOrDatacenter,
    isp: data.isp
  };
}

export function extractClientIp(headers: Record<string, string | string[] | undefined>, remoteAddr?: string): string {
  const cf = headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim()) return cf.trim();
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0]?.trim() || remoteAddr || "";
  }
  return remoteAddr ?? "";
}

export class FreeTrialManager {
  private readonly byUser = new Map<string, TrialRecord>();
  private readonly byIpHash = new Map<string, string>();

  constructor(
    private readonly ipLookup: IpLookupFn = defaultIpLookup,
    private readonly hashSalt = "openstudy-trial-salt"
  ) {}

  hashIp(ip: string): string {
    return crypto.createHash("sha256").update(`${this.hashSalt}:${ip.trim()}`).digest("hex");
  }

  getTrial(discordUserId: string, now = Date.now()): TrialRecord | null {
    const rec = this.byUser.get(discordUserId);
    if (!rec || now >= rec.expiresAt) return null;
    return rec;
  }

  async claimTrial(discordUserId: string, clientIp: string, now = Date.now()): Promise<TrialClaimResult> {
    if (this.byUser.has(discordUserId)) {
      return { allowed: false, reason: "This Discord account has already claimed a free trial." };
    }
    if (!clientIp) {
      return { allowed: false, reason: "Could not verify your network IP address." };
    }

    const rep = await this.ipLookup(clientIp);
    if (rep.isVpnOrProxy || rep.isHostingOrDatacenter || !rep.isMobileOrResidentialIsp) {
      return {
        allowed: false,
        reason: "VPN, proxy, or datacenter IPs are blocked for free trials. Please use your home Wi-Fi or mobile data."
      };
    }

    const ipHash = this.hashIp(clientIp);
    const existingOwner = this.byIpHash.get(ipHash);
    if (existingOwner && existingOwner !== discordUserId) {
      return {
        allowed: false,
        reason: "Alt detection triggered: a free trial has already been redeemed from this network."
      };
    }

    const trial: TrialRecord = {
      discordUserId,
      ipHash,
      grantedAt: now,
      expiresAt: now + FREE_TRIAL_MS,
      isp: rep.isp
    };
    this.byUser.set(discordUserId, trial);
    this.byIpHash.set(ipHash, discordUserId);
    return { allowed: true, trial };
  }

  exportState(): TrialRecord[] {
    return [...this.byUser.values()];
  }

  loadState(items: TrialRecord[]): void {
    this.byUser.clear();
    this.byIpHash.clear();
    for (const t of items) {
      this.byUser.set(t.discordUserId, t);
      this.byIpHash.set(t.ipHash, t.discordUserId);
    }
  }
}
