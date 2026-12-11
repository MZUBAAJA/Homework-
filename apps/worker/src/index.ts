import { MAX_INTERVAL_MINUTES, type PacingMode, type PlatformId } from "@openstudy/core";
import type { HomeworkSolver } from "@openstudy/solver";
export {
  closeWarmBrowserPool,
  PlaywrightPlatformBridge,
  type BridgeLaunchOptions,
  type LoginAttemptResult,
  type StudentLoginCredentials
} from "./playwrightBridge.js";
export { PLATFORM_BRIDGE_CONFIGS } from "./platformRegistry.js";
export { WeeklyScheduleManager, type WeeklyScheduleRule } from "./scheduler.js";
export { inferLoginTypeFromEmail, SchoolDiscoveryService } from "./schoolDiscovery.js";

export interface UrlHomeworkQuestion {
  id: string;
  prompt: string;
  subject?: string;
  options?: string[];
  bookworkCode?: string;
}

export interface UrlHomeworkTask {
  jobId: string;
  homeworkUrl: string;
  platform: PlatformId;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  questions: UrlHomeworkQuestion[];
  startFromQuestionIndex?: number;
}

export interface SubmissionVerificationResult {
  questionId: string;
  submitted: boolean;
  verifiedCorrect?: boolean;
  feedbackText?: string;
}

export interface BrowserPagePort {
  navigate(url: string): Promise<void>;
  submitAnswer(questionId: string, answer: string): Promise<SubmissionVerificationResult | void>;
  advanceToNextQuestion?(): Promise<UrlHomeworkQuestion[]>;
  advanceSimulatedTime?(ms: number): Promise<void>;
}

export type WorkerProgressFn = (event: {
  jobId: string;
  stage: "navigating" | "answering" | "mistake_planted" | "correcting" | "completed";
  detail: string;
}) => Promise<void> | void;

export interface PacingSchedule {
  perQuestionDelayMs: number;
  correctionDelayMs: number;
  simulatedStepMs: number;
}

/**
 * Computes per-question delay, simulated fake-time step, and the 2-4 minute delayed self-correction timer.
 */
export function computePacingSchedule(
  questionCount: number,
  pacingMode: PacingMode,
  targetDurationMinutes: number
): PacingSchedule {
  if (pacingMode === "instant" || questionCount <= 0) {
    return { perQuestionDelayMs: 0, correctionDelayMs: 0, simulatedStepMs: 0 };
  }
  const clampedMins = Math.min(Math.max(1, targetDurationMinutes), MAX_INTERVAL_MINUTES);
  const totalMs = clampedMins * 60_000;
  if (pacingMode === "fake_time") {
    // Keep server-side gaps realistic (3s-12s per question) so submissions never look like 0ms bot bursts
    const realisticGapMs = Math.min(12_000, Math.max(3_000, Math.floor((totalMs * 0.15) / questionCount)));
    return {
      perQuestionDelayMs: realisticGapMs,
      correctionDelayMs: 0,
      simulatedStepMs: Math.floor(totalMs / questionCount)
    };
  }
  // Reserve 2-4 minutes (default 3m) for the realistic self-correction pass when duration allows
  const correctionDelayMs = clampedMins >= 5 ? 180_000 : Math.floor(totalMs * 0.25);
  const remainingMs = Math.max(0, totalMs - correctionDelayMs);
  return {
    perQuestionDelayMs: Math.floor(remainingMs / questionCount),
    correctionDelayMs,
    simulatedStepMs: 0
  };
}

export function detectPlatformFromUrl(rawUrl: string): PlatformId | null {
  const host = rawUrl.toLowerCase();
  if (host.includes("sparxmaths")) return "maths";
  if (host.includes("sparxreader")) return "reader";
  if (host.includes("sparxscience")) return "science";
  if (host.includes("seneca")) return "seneca";
  if (host.includes("languagenut")) return "languagenut";
  if (host.includes("bedrock")) return "bedrock";
  if (host.includes("educake")) return "educake";
  if (host.includes("century")) return "century";
  if (host.includes("mathswatch")) return "mathswatch";
  if (host.includes("carousel")) return "carousel";
  if (host.includes("drfrost")) return "drfrost";
  if (host.includes("tassomai")) return "tassomai";
  if (host.includes("sentencebuilders")) return "sentencebuilders";
  if (host.includes("activehub")) return "activehub";
  return null;
}

/**
 * Executes homework directly on the user-supplied URL:
 * 1) Navigates to homeworkUrl
 * 2) Solves each question via HomeworkSolver (no hyphens/emojis/buzzwords, AI-trap shielded)
 * 3) Supports checkpoint resume and tracks native platform verification feedback
 * 4) Optionally plants a minor mistake on Q1 in interval mode, continues, and corrects it after 2-4 mins
 */
export async function runUrlHomeworkJob(
  task: UrlHomeworkTask,
  deps: {
    solver: HomeworkSolver;
    browser: BrowserPagePort;
    sleep?: (ms: number) => Promise<void>;
    onProgress?: WorkerProgressFn;
    onCheckpoint?: (completedIndex: number, questionId: string, verifiedCorrect?: boolean) => Promise<void> | void;
  }
): Promise<{
  solvedCount: number;
  correctedCount: number;
  verifiedCount: number;
  failedQuestionIds: string[];
}> {
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const startIdx = Math.max(0, task.startFromQuestionIndex ?? 0);

  await deps.onProgress?.({
    jobId: task.jobId,
    stage: "navigating",
    detail: `Opening ${task.homeworkUrl} (${task.platform})`
  });
  await deps.browser.navigate(task.homeworkUrl);

  if (task.questions.length === 0 || startIdx >= task.questions.length) {
    throw new Error(
      `No active questions found on ${task.platform} (${task.homeworkUrl}). Check that your student login/bookmarklet session is active and an incomplete task is available.`
    );
  }

  const schedule = computePacingSchedule(
    Math.max(1, task.questions.length - startIdx),
    task.pacingMode,
    task.targetDurationMinutes
  );

  const pendingCorrections: Array<{ id: string; correctedAnswer: string }> = [];
  let verifiedCount = 0;
  let solvedCount = 0;
  const failedQuestionIds: string[] = [];
  const seenPrompts = new Set<string>(task.questions.map((q) => `${q.id}::${q.prompt}`));

  for (let i = startIdx; i < task.questions.length; i++) {
    const q = task.questions[i]!;
    const solved = await deps.solver.solve({
      questionText: q.prompt,
      subject: q.subject,
      options: q.options
    });

    // In interval mode with >=2 questions, plant a minor realistic typo/mistake on Q1 and fix later
    if (task.pacingMode === "interval" && i === 0 && task.questions.length >= 2) {
      const minorDraft = `${solved.answer} `;
      await deps.browser.submitAnswer(q.id, minorDraft);
      pendingCorrections.push({ id: q.id, correctedAnswer: solved.answer });
      solvedCount++;
      await deps.onProgress?.({
        jobId: task.jobId,
        stage: "mistake_planted",
        detail: `Submitted initial draft for Q1, continuing and will review in 2-4 mins.`
      });
    } else {
      const res = await deps.browser.submitAnswer(q.id, solved.answer);
      const verified = res ? res.verifiedCorrect : undefined;
      if (verified === true) verifiedCount++;
      if (verified === false) failedQuestionIds.push(q.id);
      solvedCount++;
      await deps.onCheckpoint?.(i + 1, q.id, verified);
      await deps.onProgress?.({
        jobId: task.jobId,
        stage: "answering",
        detail: `Completed question ${i + 1} of ${task.questions.length}${verified === false ? " (needs review)" : ""}`
      });
    }

    if (schedule.simulatedStepMs > 0) {
      await deps.browser.advanceSimulatedTime?.(schedule.simulatedStepMs);
    }

    if (schedule.perQuestionDelayMs > 0) {
      const jitterFactor = 0.75 + Math.random() * 0.5;
      await sleep(Math.round(schedule.perQuestionDelayMs * jitterFactor));
    }

    // For single-question-per-view SPAs (e.g. Sparx), advance to the next question dynamically
    if (i === task.questions.length - 1 && task.questions.length < 50 && deps.browser.advanceToNextQuestion) {
      const nextQs = await deps.browser.advanceToNextQuestion().catch(() => []);
      for (const nq of nextQs) {
        const key = `${nq.id}::${nq.prompt}`;
        if (!seenPrompts.has(key)) {
          seenPrompts.add(key);
          task.questions.push(nq);
        }
      }
    }
  }

  if (pendingCorrections.length > 0) {
    if (schedule.correctionDelayMs > 0) {
      await sleep(schedule.correctionDelayMs);
    }
    for (const item of pendingCorrections) {
      const res = await deps.browser.submitAnswer(item.id, item.correctedAnswer);
      if (res?.verifiedCorrect === true) verifiedCount++;
    }
    await deps.onProgress?.({
      jobId: task.jobId,
      stage: "correcting",
      detail: `Noticed and corrected ${pendingCorrections.length} earlier answer(s) on review.`
    });
  }

  await deps.onProgress?.({
    jobId: task.jobId,
    stage: "completed",
    detail: `Finished ${solvedCount} question(s) on ${task.platform}.`
  });

  return {
    solvedCount,
    correctedCount: pendingCorrections.length,
    verifiedCount,
    failedQuestionIds
  };
}
