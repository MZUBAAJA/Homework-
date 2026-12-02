import { MAX_INTERVAL_MINUTES, type PacingMode, type PlatformId } from "@openstudy/core";
import type { HomeworkSolver } from "@openstudy/solver";
export { PlaywrightPlatformBridge, type StudentLoginCredentials } from "./playwrightBridge.js";
export { PLATFORM_BRIDGE_CONFIGS } from "./platformRegistry.js";
export { WeeklyScheduleManager, type WeeklyScheduleRule } from "./scheduler.js";

export interface UrlHomeworkQuestion {
  id: string;
  prompt: string;
  subject?: string;
  options?: string[];
}

export interface UrlHomeworkTask {
  jobId: string;
  homeworkUrl: string;
  platform: PlatformId;
  pacingMode: PacingMode;
  targetDurationMinutes: number;
  questions: UrlHomeworkQuestion[];
}

export interface BrowserPagePort {
  navigate(url: string): Promise<void>;
  submitAnswer(questionId: string, answer: string): Promise<void>;
}

export type WorkerProgressFn = (event: {
  jobId: string;
  stage: "navigating" | "answering" | "mistake_planted" | "correcting" | "completed";
  detail: string;
}) => Promise<void> | void;

export interface PacingSchedule {
  perQuestionDelayMs: number;
  correctionDelayMs: number;
}

/**
 * Computes per-question delay and the 2-4 minute delayed self-correction timer.
 */
export function computePacingSchedule(
  questionCount: number,
  pacingMode: PacingMode,
  targetDurationMinutes: number
): PacingSchedule {
  if (pacingMode === "instant" || questionCount <= 0) {
    return { perQuestionDelayMs: 0, correctionDelayMs: 0 };
  }
  const clampedMins = Math.min(Math.max(1, targetDurationMinutes), MAX_INTERVAL_MINUTES);
  const totalMs = clampedMins * 60_000;
  // Reserve 2-4 minutes (default 3m) for the realistic self-correction pass when duration allows
  const correctionDelayMs = clampedMins >= 5 ? 180_000 : Math.floor(totalMs * 0.25);
  const remainingMs = Math.max(0, totalMs - correctionDelayMs);
  return {
    perQuestionDelayMs: Math.floor(remainingMs / questionCount),
    correctionDelayMs
  };
}

export function detectPlatformFromUrl(rawUrl: string): PlatformId | null {
  const host = rawUrl.toLowerCase();
  if (host.includes("sparxmaths")) return "maths";
  if (host.includes("sparxreader")) return "reader";
  if (host.includes("sparxscience")) return "science";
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
 * 3) Optionally plants a minor mistake on Q1 in interval mode, continues, and corrects it after 2-4 mins
 */
export async function runUrlHomeworkJob(
  task: UrlHomeworkTask,
  deps: {
    solver: HomeworkSolver;
    browser: BrowserPagePort;
    sleep?: (ms: number) => Promise<void>;
    onProgress?: WorkerProgressFn;
  }
): Promise<{ solvedCount: number; correctedCount: number }> {
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const schedule = computePacingSchedule(
    task.questions.length,
    task.pacingMode,
    task.targetDurationMinutes
  );

  await deps.onProgress?.({
    jobId: task.jobId,
    stage: "navigating",
    detail: `Opening ${task.homeworkUrl} (${task.platform})`
  });
  await deps.browser.navigate(task.homeworkUrl);

  const pendingCorrections: Array<{ id: string; correctedAnswer: string }> = [];

  for (let i = 0; i < task.questions.length; i++) {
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
      await deps.onProgress?.({
        jobId: task.jobId,
        stage: "mistake_planted",
        detail: `Submitted initial draft for Q1, continuing and will review in 2-4 mins.`
      });
    } else {
      await deps.browser.submitAnswer(q.id, solved.answer);
      await deps.onProgress?.({
        jobId: task.jobId,
        stage: "answering",
        detail: `Completed question ${i + 1} of ${task.questions.length}`
      });
    }

    if (schedule.perQuestionDelayMs > 0) {
      await sleep(schedule.perQuestionDelayMs);
    }
  }

  if (pendingCorrections.length > 0) {
    if (schedule.correctionDelayMs > 0) {
      await sleep(schedule.correctionDelayMs);
    }
    for (const item of pendingCorrections) {
      await deps.browser.submitAnswer(item.id, item.correctedAnswer);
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
    detail: `Finished all ${task.questions.length} questions on ${task.platform}.`
  });

  return {
    solvedCount: task.questions.length,
    correctedCount: pendingCorrections.length
  };
}
