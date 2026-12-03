export type ProviderId = "nvidia" | "gemini" | "groq" | "openai";

export type TaskKind =
  | "reasoning_math"
  | "humanized_writing"
  | "fast_mcq"
  | "vision_ocr";

export type ModelTier = "S" | "A" | "B";

export interface RankedModel {
  provider: ProviderId;
  model: string;
  tier: ModelTier;
  /** Lower rank number = higher priority (1 is best). */
  rank: number;
  supportsVision?: boolean;
}

export type KeyStatus = "active" | "rate_limited" | "invalid";

export interface FleetKeyRecord {
  id: string;
  provider: ProviderId;
  apiKey: string;
  label?: string;
  status: KeyStatus;
  /** Epoch ms when a rate-limited key becomes eligible again. */
  cooldownUntil: number;
  consecutiveRateLimits: number;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  lastUsedAt: number;
  lastError?: string;
}

export type PacingMode = "instant" | "interval" | "fake_time";

/** Maximum custom interval duration: 2 hours 30 minutes (150 minutes). */
export const MAX_INTERVAL_MINUTES = 150;

export type LoginType = "normal" | "google" | "microsoft";
export type AuthMode = "credentials" | "bookmarklet";
export * from "./config.js";

export type PlatformId =
  | "maths"
  | "reader"
  | "science"
  | "seneca"
  | "languagenut"
  | "bedrock"
  | "educake"
  | "century"
  | "mathswatch"
  | "carousel"
  | "drfrost"
  | "tassomai"
  | "sentencebuilders"
  | "activehub";

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  description: string;
  requiresSchool: boolean;
  status: "working" | "degraded" | "offline";
}

export const SUPPORTED_PLATFORMS: PlatformInfo[] = [
  { id: "maths", name: "Maths", description: "Sparx Maths", requiresSchool: true, status: "working" },
  { id: "reader", name: "Reader", description: "Sparx Reader", requiresSchool: true, status: "working" },
  { id: "science", name: "Science", description: "Sparx Science", requiresSchool: true, status: "working" },
  { id: "seneca", name: "Seneca", description: "Seneca Learning", requiresSchool: false, status: "working" },
  { id: "languagenut", name: "LanguageNut", description: "LanguageNut MFL", requiresSchool: false, status: "working" },
  { id: "bedrock", name: "Bedrock", description: "Bedrock Learning", requiresSchool: false, status: "working" },
  { id: "educake", name: "Educake", description: "Educake Quizzes", requiresSchool: false, status: "working" },
  { id: "century", name: "Century", description: "Century Tech", requiresSchool: false, status: "working" },
  { id: "mathswatch", name: "MathsWatch", description: "MathsWatch", requiresSchool: false, status: "working" },
  { id: "carousel", name: "Carousel", description: "Carousel Learning", requiresSchool: false, status: "working" },
  { id: "drfrost", name: "DrFrost", description: "DrFrost Maths", requiresSchool: false, status: "working" },
  { id: "tassomai", name: "Tassomai", description: "Tassomai", requiresSchool: false, status: "working" },
  { id: "sentencebuilders", name: "SentenceBuilders", description: "SentenceBuilders", requiresSchool: false, status: "working" },
  { id: "activehub", name: "ActiveHub", description: "Pearson ActiveHub", requiresSchool: false, status: "working" }
];

export interface SchoolMatch {
  name: string;
  town?: string;
  postcode?: string;
  website?: string;
  platformLoginUrl?: string;
  ssoHint?: LoginType;
  source: "cache" | "sparx_directory" | "web_search" | "user_input";
}

export interface DiscoveredHomeworkItem {
  id: string;
  platform: PlatformId;
  title: string;
  dueLabel?: string;
  progressText?: string;
  statusBadge?: "new" | "late" | "in_progress" | "completed" | "due";
  url: string;
}

export interface HomeworkAttemptRecord {
  id: string;
  userId: string;
  platform: PlatformId;
  subject: string;
  topic: string;
  subtopic?: string;
  questionPrompt: string;
  correctOnFirstTry: boolean;
  neededCorrection: boolean;
  timestamp: number;
}

export interface GeneratedPaperQuestion {
  number: number;
  topic: string;
  marks: number;
  question: string;
  markScheme: string;
}

export interface GeneratedQuestionPaper {
  title: string;
  subject: string;
  focusTopics: string[];
  totalMarks: number;
  questions: GeneratedPaperQuestion[];
  generatedAt: number;
}

export interface GuildConfig {
  guildId: string;
  adminRoleId?: string;
  staffRoleId?: string;
  premiumRoleId?: string;
  reviewChannelId?: string;
  faqChannelId?: string;
  queueChannelId?: string;
  premiumChannelId?: string;
  ticketChannelId?: string;
}
