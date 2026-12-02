import fs from "node:fs";
import path from "node:path";
import type { PlatformId } from "./index.js";

export interface AppConfig {
  brandName: string;
  port: number;
  publicBaseUrl: string;
  premiumMode: "free" | "paywall";
  paymentMethods: Array<"stripe" | "link" | "crypto" | "upi" | "ticket">;
  priceLabel: string;
  maxIntervalMinutes: number;
  weeklyScheduleEnabled: boolean;
  mcpEnabled: boolean;
  enabledPlatforms: PlatformId[];
}

const DEFAULT_CONFIG: AppConfig = {
  brandName: "OpenStudy",
  port: 3000,
  publicBaseUrl: "http://localhost:3000",
  premiumMode: "paywall",
  paymentMethods: ["stripe", "link", "crypto", "upi", "ticket"],
  priceLabel: "£10 once - unlimited access",
  maxIntervalMinutes: 150,
  weeklyScheduleEnabled: true,
  mcpEnabled: true,
  enabledPlatforms: [
    "maths",
    "reader",
    "science",
    "languagenut",
    "bedrock",
    "educake",
    "century",
    "mathswatch",
    "carousel",
    "drfrost",
    "tassomai",
    "sentencebuilders",
    "activehub"
  ]
};

export function loadAppConfig(
  configPath = process.env.APP_CONFIG_PATH ?? path.resolve(process.cwd(), "config.json"),
  env = process.env
): AppConfig {
  let fileCfg: Partial<AppConfig> = {};
  if (fs.existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<AppConfig>;
    } catch {
      fileCfg = {};
    }
  }

  return {
    ...DEFAULT_CONFIG,
    ...fileCfg,
    brandName: env.BOT_BRAND_NAME ?? fileCfg.brandName ?? DEFAULT_CONFIG.brandName,
    port: Number(env.PORT ?? fileCfg.port ?? DEFAULT_CONFIG.port),
    publicBaseUrl: env.PUBLIC_BASE_URL ?? fileCfg.publicBaseUrl ?? DEFAULT_CONFIG.publicBaseUrl,
    premiumMode:
      env.PREMIUM_MODE === "free" || env.PREMIUM_MODE === "paywall"
        ? env.PREMIUM_MODE
        : fileCfg.premiumMode ?? DEFAULT_CONFIG.premiumMode
  };
}
