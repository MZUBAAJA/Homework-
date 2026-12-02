import crypto from "node:crypto";
import type { FreeTrialManager } from "./antiAlt.js";

export type PremiumMode = "free" | "paywall";
export type PaymentMethodId = "stripe" | "link" | "crypto" | "upi" | "ticket";

export interface BillingConfig {
  mode: PremiumMode;
  enabledMethods: PaymentMethodId[];
  priceLabel: string;
  stripeCheckoutUrl?: string;
  customPaymentLink?: string;
  cryptoAddress?: string;
  cryptoNetwork?: string;
  upiId?: string;
}

export interface PremiumGrant {
  userId: string;
  source: PaymentMethodId | "licence_key" | "admin";
  grantedAt: number;
  reference?: string;
}

export function loadBillingConfigFromEnv(env = process.env): BillingConfig {
  const mode: PremiumMode = env.PREMIUM_MODE === "free" ? "free" : "paywall";
  const rawMethods = (env.PAYMENT_METHODS ?? "stripe,link,crypto,upi,ticket")
    .split(",")
    .map((m) => m.trim().toLowerCase())
    .filter((m): m is PaymentMethodId =>
      ["stripe", "link", "crypto", "upi", "ticket"].includes(m)
    );

  return {
    mode,
    enabledMethods: rawMethods.length > 0 ? rawMethods : ["ticket"],
    priceLabel: env.PREMIUM_PRICE_LABEL ?? "£10 once - unlimited access",
    stripeCheckoutUrl: env.STRIPE_CHECKOUT_URL || undefined,
    customPaymentLink: env.CUSTOM_PAYMENT_LINK || undefined,
    cryptoAddress: env.CRYPTO_PAY_ADDRESS || undefined,
    cryptoNetwork: env.CRYPTO_NETWORK || "USDT (TRC20/ERC20)",
    upiId: env.UPI_ID || undefined
  };
}

export class BillingManager {
  private readonly grants = new Map<string, PremiumGrant>();
  private readonly licenceKeys = new Set<string>();

  constructor(
    private readonly config: BillingConfig,
    private readonly trialManager?: FreeTrialManager
  ) {}

  getConfig(): BillingConfig {
    return this.config;
  }

  addLicenceKey(key: string): void {
    if (key.trim()) this.licenceKeys.add(key.trim());
  }

  generateLicenceKey(): string {
    const hex = crypto.randomBytes(16).toString("hex").toUpperCase();
    const key = `OS-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
    this.licenceKeys.add(key);
    return key;
  }

  redeemLicenceKey(userId: string, rawKey: string, now = Date.now()): boolean {
    const key = rawKey.trim();
    if (!this.licenceKeys.has(key)) return false;
    this.licenceKeys.delete(key);
    this.grantPremium(userId, "licence_key", key, now);
    return true;
  }

  grantPremium(
    userId: string,
    source: PremiumGrant["source"],
    reference?: string,
    now = Date.now()
  ): PremiumGrant {
    const grant: PremiumGrant = { userId, source, grantedAt: now, reference };
    this.grants.set(userId, grant);
    return grant;
  }

  hasAccess(userId: string, now = Date.now()): { allowed: boolean; reason: "free_mode" | "premium" | "trial" | "locked" } {
    if (this.config.mode === "free") {
      return { allowed: true, reason: "free_mode" };
    }
    if (this.grants.has(userId)) {
      return { allowed: true, reason: "premium" };
    }
    if (this.trialManager?.getTrial(userId, now)) {
      return { allowed: true, reason: "trial" };
    }
    return { allowed: false, reason: "locked" };
  }

  exportState(): { grants: PremiumGrant[]; licenceKeys: string[] } {
    return { grants: [...this.grants.values()], licenceKeys: [...this.licenceKeys] };
  }

  loadState(state: { grants?: PremiumGrant[]; licenceKeys?: string[] }): void {
    if (state.grants) {
      this.grants.clear();
      for (const g of state.grants) this.grants.set(g.userId, g);
    }
    if (state.licenceKeys) {
      this.licenceKeys.clear();
      for (const k of state.licenceKeys) this.licenceKeys.add(k);
    }
  }
}
