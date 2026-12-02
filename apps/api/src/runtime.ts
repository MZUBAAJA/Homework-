import { loadAppConfig, type AppConfig, type PlatformId } from "@openstudy/core";
import { HomeworkSolver } from "@openstudy/solver";
import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import {
  FlashcardManager,
  PerformanceStore,
  QuestionPaperGenerator,
  RevisionTeacher
} from "@openstudy/tutor";
import {
  detectPlatformFromUrl,
  PLATFORM_BRIDGE_CONFIGS,
  PlaywrightPlatformBridge,
  runUrlHomeworkJob,
  WeeklyScheduleManager
} from "@openstudy/worker";
import { EncryptedAccountStore } from "./accountStore.js";
import { FreeTrialManager } from "./antiAlt.js";
import { BillingManager, loadBillingConfigFromEnv } from "./billing.js";
import { BookmarkletStore } from "./bookmarklet.js";
import { SessionSigner } from "./security.js";
import { CredentialVault } from "./vault.js";

export interface WebHomeworkJob {
  jobId: string;
  userId: string;
  homeworkUrl: string;
  platform: string;
  pacingMode: "instant" | "interval";
  targetDurationMinutes: number;
  status: "queued" | "running" | "completed" | "failed";
  detail?: string;
}

export interface AppRuntime {
  appConfig: AppConfig;
  signer: SessionSigner;
  vault: CredentialVault;
  keyPool: KeyPool;
  fleetClient: FleetClient;
  solver: HomeworkSolver;
  perfStore: PerformanceStore;
  flashcardManager: FlashcardManager;
  revisionTeacher: RevisionTeacher;
  paperGenerator: QuestionPaperGenerator;
  trialManager: FreeTrialManager;
  billing: BillingManager;
  bookmarklets: BookmarkletStore;
  accountStore: EncryptedAccountStore;
  scheduleManager: WeeklyScheduleManager;
  browserSemaphore: BrowserSemaphore;
  executeWebJob: (job: WebHomeworkJob) => Promise<void>;
  startSchedulerLoop: () => NodeJS.Timeout;
}

export class BrowserSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrent = 2) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export function createAppRuntime(overrides?: {
  sessionSecret?: string;
  credentialKey?: string;
  appConfig?: AppConfig;
}): AppRuntime {
  const appConfig = overrides?.appConfig ?? loadAppConfig();
  const signer = new SessionSigner(overrides?.sessionSecret ?? process.env.SESSION_SECRET ?? "");
  const vault = new CredentialVault(
    overrides?.credentialKey ?? process.env.CREDENTIAL_ENCRYPTION_KEY ?? ""
  );

  const keyPool = new KeyPool();
  if (process.env.NVIDIA_API_KEYS) keyPool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
  if (process.env.GEMINI_API_KEYS) keyPool.importFromText("gemini", process.env.GEMINI_API_KEYS);
  if (process.env.GROQ_API_KEYS) keyPool.importFromText("groq", process.env.GROQ_API_KEYS);
  if (process.env.OPENAI_API_KEYS) keyPool.importFromText("openai", process.env.OPENAI_API_KEYS);

  const fleetClient = new FleetClient(keyPool);
  const solver = new HomeworkSolver(fleetClient);
  const perfStore = new PerformanceStore();
  const flashcardManager = new FlashcardManager(perfStore, fleetClient);
  const revisionTeacher = new RevisionTeacher(fleetClient, perfStore);
  const paperGenerator = new QuestionPaperGenerator(fleetClient, perfStore);
  const trialManager = new FreeTrialManager();
  const billingCfg = loadBillingConfigFromEnv();
  billingCfg.mode = appConfig.premiumMode;
  const billing = new BillingManager(billingCfg, trialManager);
  const bookmarklets = new BookmarkletStore(vault);
  const accountStore = new EncryptedAccountStore(vault);
  const scheduleManager = new WeeklyScheduleManager();

  const maxBrowsers = Math.max(1, Number(process.env.MAX_CONCURRENT_BROWSERS ?? 2));
  const browserSemaphore = new BrowserSemaphore(maxBrowsers);

  const executeWebJob = async (job: WebHomeworkJob) =>
    browserSemaphore.run(async () => {
      const bridge = new PlaywrightPlatformBridge();
      const resolvedPlatform = (
        job.platform === "auto" ? detectPlatformFromUrl(job.homeworkUrl) ?? "maths" : job.platform
      ) as PlatformId;
      try {
        await bridge.launch(process.env.HEADLESS !== "false");
        await bridge.navigate(job.homeworkUrl);
        const questions = await bridge.extractQuestions();
        await runUrlHomeworkJob(
          {
            jobId: job.jobId,
            homeworkUrl: job.homeworkUrl,
            platform: resolvedPlatform,
            pacingMode: job.pacingMode,
            targetDurationMinutes: job.targetDurationMinutes,
            questions
          },
          { solver, browser: bridge }
        );
        perfStore.recordAttempt({
          id: job.jobId,
          userId: job.userId,
          platform: resolvedPlatform,
          subject: resolvedPlatform,
          topic: `${resolvedPlatform} homework`,
          questionPrompt: questions[0]?.prompt ?? "Completed session",
          correctOnFirstTry: true,
          neededCorrection: job.pacingMode === "interval",
          timestamp: Date.now()
        });
      } finally {
        await bridge.close();
      }
    });

  const startSchedulerLoop = () =>
    setInterval(() => {
      if (!appConfig.weeklyScheduleEnabled) return;
      const due = scheduleManager.getDueRules();
      for (const rule of due) {
        if (!billing.hasAccess(rule.userId).allowed) continue; // Enforce active premium/trial on scheduled jobs
        scheduleManager.markExecuted(rule.id);
        const url = rule.homeworkUrl ?? PLATFORM_BRIDGE_CONFIGS[rule.platform].loginUrl;
        void executeWebJob({
          jobId: `sched-${rule.id}`,
          userId: rule.userId,
          homeworkUrl: url,
          platform: rule.platform,
          pacingMode: rule.pacingMode,
          targetDurationMinutes: rule.targetDurationMinutes,
          status: "running"
        }).catch((err) => console.error("Scheduled job failed:", err));
      }
    }, 30_000);

  return {
    appConfig,
    signer,
    vault,
    keyPool,
    fleetClient,
    solver,
    perfStore,
    flashcardManager,
    revisionTeacher,
    paperGenerator,
    trialManager,
    billing,
    bookmarklets,
    accountStore,
    scheduleManager,
    browserSemaphore,
    executeWebJob,
    startSchedulerLoop
  };
}
