import {
  loadAppConfig,
  type AppConfig,
  type DiscoveredHomeworkItem,
  type PacingMode,
  type PlatformId
} from "@openstudy/core";
import { createDatabaseFromEnv, type StudyDatabase } from "@openstudy/db";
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
  SchoolDiscoveryService,
  WeeklyScheduleManager
} from "@openstudy/worker";
import { EncryptedAccountStore } from "./accountStore.js";
import { FreeTrialManager } from "./antiAlt.js";
import { BillingManager, loadBillingConfigFromEnv } from "./billing.js";
import { BookmarkletStore } from "./bookmarklet.js";
import { DurableJobStore } from "./jobQueue.js";
import { SessionSigner } from "./security.js";
import { EncryptedSessionCache } from "./sessionCache.js";
import { CredentialVault } from "./vault.js";

export interface WebHomeworkJob {
  jobId: string;
  userId: string;
  homeworkUrl: string;
  platform: string;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  status: "queued" | "running" | "completed" | "failed";
  detail?: string;
}

export interface AppRuntime {
  appConfig: AppConfig;
  db: StudyDatabase;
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
  schoolDiscovery: SchoolDiscoveryService;
  sessionCache: EncryptedSessionCache;
  jobQueue: DurableJobStore;
  browserSemaphore: BrowserSemaphore;
  executeWebJob: (job: WebHomeworkJob) => Promise<void>;
  getPendingHomework: (userId: string) => DiscoveredHomeworkItem[];
  scanPendingHomework: (userId: string, platform?: PlatformId) => Promise<DiscoveredHomeworkItem[]>;
  startSchedulerLoop: () => NodeJS.Timeout;
  initPersistence: () => Promise<void>;
  persistAll: () => Promise<void>;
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
  const db = createDatabaseFromEnv();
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

  const webSearch = async (query: string) => {
    try {
      const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
      };
      const hits: Array<{ title: string; url: string; snippet: string }> = [];
      if (data.AbstractURL && data.AbstractText) {
        hits.push({
          title: data.Heading || query,
          url: data.AbstractURL,
          snippet: data.AbstractText
        });
      }
      for (const topic of data.RelatedTopics ?? []) {
        if (topic.FirstURL && topic.Text) {
          hits.push({ title: topic.Text.slice(0, 80), url: topic.FirstURL, snippet: topic.Text });
        }
        if (hits.length >= 5) break;
      }
      return hits;
    } catch {
      return [];
    }
  };

  const paperGenerator = new QuestionPaperGenerator(fleetClient, perfStore, webSearch);
  const trialManager = new FreeTrialManager();
  const billingCfg = loadBillingConfigFromEnv();
  billingCfg.mode = appConfig.premiumMode;
  const billing = new BillingManager(billingCfg, trialManager);
  const bookmarklets = new BookmarkletStore(vault);
  const accountStore = new EncryptedAccountStore(vault);
  const scheduleManager = new WeeklyScheduleManager();
  const schoolDiscovery = new SchoolDiscoveryService({
    webSearch: async (q) => (await webSearch(q)).map((h) => `${h.url} ${h.snippet}`)
  });
  const sessionCache = new EncryptedSessionCache(vault);
  const jobQueue = new DurableJobStore();

  const maxBrowsers = Math.max(1, Number(process.env.MAX_CONCURRENT_BROWSERS ?? 2));
  const browserSemaphore = new BrowserSemaphore(maxBrowsers);
  const discoveredHomework = new Map<string, DiscoveredHomeworkItem[]>();

  const getPendingHomework = (userId: string): DiscoveredHomeworkItem[] =>
    discoveredHomework.get(userId) ?? [];

  const scanPendingHomework = async (
    userId: string,
    platformFilter?: PlatformId
  ): Promise<DiscoveredHomeworkItem[]> => {
    const accounts = accountStore
      .listForUser(userId)
      .filter((a) => !platformFilter || a.platform === platformFilter);
    if (accounts.length === 0 && !platformFilter) return getPendingHomework(userId);

    const targets: Array<{ platform: PlatformId; accountId?: string }> =
      accounts.length > 0
        ? accounts.map((a) => ({ platform: a.platform, accountId: a.id }))
        : [{ platform: platformFilter! }];

    const collected: DiscoveredHomeworkItem[] = [];

    await browserSemaphore.run(async () => {
      for (const target of targets) {
        const bridge = new PlaywrightPlatformBridge(schoolDiscovery);
        const savedState = sessionCache.loadSession(userId, target.platform);
        try {
          await bridge.launch({
            headless: process.env.HEADLESS !== "false",
            storageStateJson: savedState ?? undefined,
            fastMode: true,
            useWarmPool: true
          });

          if (target.accountId) {
            const creds = accountStore.decryptForWorker(userId, target.accountId);
            if (creds && creds.emailOrUsername && creds.password) {
              const loginRes = await bridge.loginWithCredentials({
                platform: target.platform,
                schoolName: creds.schoolName,
                emailOrUsername: creds.emailOrUsername,
                password: creds.password,
                loginType: creds.loginType
              });
              if (!loginRes.ok) continue;
              const freshState = await bridge.exportStorageState();
              if (freshState) sessionCache.saveSession(userId, target.platform, freshState);
            }
          }

          const items = await bridge.discoverHomeworkList(target.platform);
          collected.push(...items);
        } finally {
          await bridge.close();
        }
      }
    });

    discoveredHomework.set(userId, collected);
    await persistAll().catch(() => undefined);
    return collected;
  };

  const executeWebJob = async (job: WebHomeworkJob) =>
    browserSemaphore.run(async () => {
      const workerId = `api-worker-${process.pid}`;
      const bridge = new PlaywrightPlatformBridge(schoolDiscovery);
      const resolvedPlatform = (
        job.platform === "auto" ? detectPlatformFromUrl(job.homeworkUrl) ?? "maths" : job.platform
      ) as PlatformId;
      const savedState = sessionCache.loadSession(job.userId, resolvedPlatform);

      try {
        await bridge.launch({
          headless: process.env.HEADLESS !== "false",
          storageStateJson: savedState ?? undefined,
          fastMode: true,
          useWarmPool: true
        });

        let targetUrl = job.homeworkUrl;
        const savedMeta = accountStore
          .listForUser(job.userId)
          .find((a) => a.platform === resolvedPlatform);
        const account = savedMeta ? accountStore.decryptForWorker(job.userId, savedMeta.id) : null;

        // Authenticate via cached session or saved credentials before navigating
        if (account && account.emailOrUsername && account.password) {
          const loginRes = await bridge.loginWithCredentials({
            platform: resolvedPlatform,
            schoolName: account.schoolName,
            emailOrUsername: account.emailOrUsername,
            password: account.password,
            loginType: account.loginType
          });
          if (!loginRes.ok) {
            throw new Error(loginRes.reason ?? "Login failed");
          }
          const freshState = await bridge.exportStorageState();
          if (freshState) sessionCache.saveSession(job.userId, resolvedPlatform, freshState);
        }

        // If user didn't supply a direct task URL, discover active homework from platform dashboard
        if (!targetUrl || targetUrl === PLATFORM_BRIDGE_CONFIGS[resolvedPlatform].loginUrl) {
          const discovered = await bridge.discoverActiveHomeworkUrl(resolvedPlatform);
          if (!discovered) {
            throw new Error(
              `No incomplete homework tasks found on ${resolvedPlatform} (session may have expired or all tasks are complete).`
            );
          }
          targetUrl = discovered;
        }

        await bridge.navigate(targetUrl);
        const questions = await bridge.extractQuestions();
        const existingRecord = jobQueue.getJob(job.jobId);

        const result = await runUrlHomeworkJob(
          {
            jobId: job.jobId,
            homeworkUrl: targetUrl,
            platform: resolvedPlatform,
            pacingMode: job.pacingMode,
            targetDurationMinutes: job.targetDurationMinutes,
            questions,
            startFromQuestionIndex: existingRecord?.completedQuestionIndex ?? 0
          },
          {
            solver,
            browser: bridge,
            onCheckpoint: async (completedIdx, _qId) => {
              jobQueue.checkpoint(job.jobId, workerId, completedIdx, completedIdx);
              await persistAll().catch(() => undefined);
            }
          }
        );

        const freshState = await bridge.exportStorageState();
        if (freshState) sessionCache.saveSession(job.userId, resolvedPlatform, freshState);

        const allVerified = result.failedQuestionIds.length === 0;
        perfStore.recordAttempt({
          id: job.jobId,
          userId: job.userId,
          platform: resolvedPlatform,
          subject: resolvedPlatform,
          topic: `${resolvedPlatform} homework`,
          questionPrompt: questions[0]?.prompt ?? "Completed session",
          correctOnFirstTry: allVerified,
          neededCorrection: job.pacingMode === "interval" || !allVerified,
          timestamp: Date.now()
        });

        if (questions.length > 0) {
          await flashcardManager.generateFromHomework(
            job.userId,
            questions.slice(0, 6).map((q) => ({
              subject: resolvedPlatform,
              topic: `${resolvedPlatform} homework`,
              questionPrompt: q.prompt
            })),
            Math.min(questions.length, 6),
            job.jobId
          );
        }
      } finally {
        await bridge.close();
      }
    });

  const startSchedulerLoop = () =>
    setInterval(() => {
      void persistAll().catch(() => undefined);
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

  const initPersistence = async () => {
    let needsMigration = false;
    const encKeys = await db.getState<string>("keyPoolEnc");
    if (encKeys) {
      keyPool.loadSnapshot(JSON.parse(vault.decrypt(encKeys, "runtime|keyPool")));
    } else {
      const legacyKeys = await db.getState<ReturnType<KeyPool["exportSnapshot"]>>("keyPool");
      if (legacyKeys) {
        keyPool.loadSnapshot(legacyKeys);
        await db.setState("keyPool", null);
        needsMigration = true;
      }
    }

    const savedAccounts = await db.getState<ReturnType<EncryptedAccountStore["exportState"]>>("accounts");
    if (savedAccounts) accountStore.loadState(savedAccounts);

    const savedTrials = await db.getState<ReturnType<FreeTrialManager["exportState"]>>("trials");
    if (savedTrials) trialManager.loadState(savedTrials);

    const encBilling = await db.getState<string>("billingEnc");
    if (encBilling) {
      billing.loadState(JSON.parse(vault.decrypt(encBilling, "runtime|billing")));
    } else {
      const legacyBilling = await db.getState<ReturnType<BillingManager["exportState"]>>("billing");
      if (legacyBilling) {
        billing.loadState(legacyBilling);
        await db.setState("billing", null);
        needsMigration = true;
      }
    }

    const savedCards = await db.getState<ReturnType<FlashcardManager["exportState"]>>("flashcards");
    if (savedCards) flashcardManager.loadState(savedCards);

    const savedSchedules = await db.getState<ReturnType<WeeklyScheduleManager["exportState"]>>("schedules");
    if (savedSchedules) scheduleManager.loadState(savedSchedules);

    const savedSessions = await db.getState<ReturnType<EncryptedSessionCache["exportState"]>>("sessionCache");
    if (savedSessions) sessionCache.loadState(savedSessions);

    const savedJobs = await db.getState<ReturnType<DurableJobStore["exportState"]>>("jobQueue");
    if (savedJobs) jobQueue.loadState(savedJobs);

    const savedPerf = await db.getState<ReturnType<PerformanceStore["exportState"]>>("perfStore");
    if (savedPerf) perfStore.loadState(savedPerf);

    const savedDiscovered = await db.getState<Record<string, DiscoveredHomeworkItem[]>>("discoveredHomework");
    if (savedDiscovered) {
      discoveredHomework.clear();
      for (const [uid, list] of Object.entries(savedDiscovered)) {
        discoveredHomework.set(uid, list);
      }
    }

    if (needsMigration) await persistAll();
  };

  const persistAll = async () => {
    await db.setState("keyPoolEnc", vault.encrypt(JSON.stringify(keyPool.exportSnapshot()), "runtime|keyPool"));
    await db.setState("accounts", accountStore.exportState());
    await db.setState("trials", trialManager.exportState());
    await db.setState("billingEnc", vault.encrypt(JSON.stringify(billing.exportState()), "runtime|billing"));
    await db.setState("flashcards", flashcardManager.exportState());
    await db.setState("schedules", scheduleManager.exportState());
    await db.setState("sessionCache", sessionCache.exportState());
    await db.setState("jobQueue", jobQueue.exportState());
    await db.setState("perfStore", perfStore.exportState());
    await db.setState("discoveredHomework", Object.fromEntries(discoveredHomework));
  };

  return {
    appConfig,
    db,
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
    schoolDiscovery,
    sessionCache,
    jobQueue,
    browserSemaphore,
    executeWebJob,
    getPendingHomework,
    scanPendingHomework,
    startSchedulerLoop,
    initPersistence,
    persistAll
  };
}
