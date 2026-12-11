import { describe, expect, it } from "vitest";
import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import { HomeworkSolver } from "@openstudy/solver";
import { computePacingSchedule, detectPlatformFromUrl, runUrlHomeworkJob, WeeklyScheduleManager } from "./index.js";
import { typeLikeHuman } from "./playwrightBridge.js";

describe("URL Homework Worker", () => {
  it("detects platform from URL and computes instant vs interval + 3m correction schedule", () => {
    expect(detectPlatformFromUrl("https://www.sparxmaths.uk/student/package")).toBe("maths");
    expect(detectPlatformFromUrl("https://app.educake.co.uk/quiz")).toBe("educake");

    expect(computePacingSchedule(5, "instant", 30)).toEqual({
      perQuestionDelayMs: 0,
      correctionDelayMs: 0,
      simulatedStepMs: 0
    });

    const interval = computePacingSchedule(4, "interval", 30);
    expect(interval.correctionDelayMs).toBe(180_000); // 3 minutes delayed review
    expect(interval.perQuestionDelayMs).toBeGreaterThan(0);
  });

  it("navigates to homework URL, plants minor draft in interval mode, and corrects it on review", async () => {
    const pool = new KeyPool();
    pool.addKey("groq", "gsk-test");
    const fleet = new FleetClient(pool, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: "x = 5" } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });
    const solver = new HomeworkSolver(fleet);

    const submissions: Array<{ id: string; answer: string }> = [];
    const stages: string[] = [];

    const result = await runUrlHomeworkJob(
      {
        jobId: "job-1",
        homeworkUrl: "https://www.sparxmaths.uk/student/task/1",
        platform: "maths",
        pacingMode: "interval",
        targetDurationMinutes: 10,
        questions: [
          { id: "q1", prompt: "Solve 2x = 10" },
          { id: "q2", prompt: "Solve 3x = 15" }
        ]
      },
      {
        solver,
        browser: {
          navigate: async () => undefined,
          submitAnswer: async (id, answer) => {
            submissions.push({ id, answer });
          }
        },
        sleep: async () => undefined,
        onProgress: (ev) => {
          stages.push(ev.stage);
        }
      }
    );

    expect(result).toEqual({
      solvedCount: 2,
      correctedCount: 1,
      verifiedCount: 0,
      failedQuestionIds: []
    });
    expect(stages).toEqual(["navigating", "mistake_planted", "answering", "correcting", "completed"]);
    expect(submissions[submissions.length - 1]).toEqual({ id: "q1", answer: "x = 5" });
  });

  it("types slowly word by word with random thinking pauses via typeLikeHuman", async () => {
    const typedChunks: Array<{ text: string; delay?: number }> = [];
    const pauses: number[] = [];

    await typeLikeHuman(
      {
        click: async () => undefined,
        fill: async () => undefined,
        pressSequentially: async (text, opts) => {
          typedChunks.push({ text, delay: opts?.delay });
        }
      },
      "Plants use sunlight. They make food.",
      async (ms) => {
        pauses.push(ms);
      },
      () => 0.5
    );

    expect(typedChunks.length).toBeGreaterThan(3);
    expect(typedChunks.every((c) => (c.delay ?? 0) >= 45)).toBe(true);
    expect(pauses.length).toBeGreaterThanOrEqual(2); // thinking pauses after sentences
  });

  it("triggers weekly scheduled homework rules at matching UTC day & time", () => {
    const mgr = new WeeklyScheduleManager();
    const rule = mgr.createRule({
      userId: "u1",
      platform: "maths",
      dayOfWeek: 4, // Thursday
      timeUtc: "08:00",
      pacingMode: "interval",
      targetDurationMinutes: 30,
      enabled: true
    });

    const thurs0800 = Date.UTC(2026, 11, 3, 8, 0, 0); // 2026-12-03 is Thursday
    expect(mgr.getDueRules(thurs0800).map((r) => r.id)).toContain(rule.id);
    mgr.markExecuted(rule.id, thurs0800);
    expect(mgr.getDueRules(thurs0800 + 10_000).length).toBe(0);
  });

  it("rejects empty question lists instead of insta-completing with 0 tasks done", async () => {
    const pool = new KeyPool();
    const solver = new HomeworkSolver(new FleetClient(pool));
    await expect(
      runUrlHomeworkJob(
        {
          jobId: "job-empty",
          homeworkUrl: "https://www.sparxmaths.uk/student/",
          platform: "maths",
          pacingMode: "instant",
          targetDurationMinutes: 0,
          questions: []
        },
        {
          solver,
          browser: {
            navigate: async () => undefined,
            submitAnswer: async () => undefined
          }
        }
      )
    ).rejects.toThrow("No active questions found");
  });

  it("advances dynamically across single-question Sparx views via advanceToNextQuestion", async () => {
    const pool = new KeyPool();
    pool.addKey("groq", "gsk-test");
    const fleet = new FleetClient(pool, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: "12" } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });
    const solver = new HomeworkSolver(fleet);
    const submitted: string[] = [];
    let step = 0;

    const result = await runUrlHomeworkJob(
      {
        jobId: "job-dyn",
        homeworkUrl: "https://www.sparxmaths.uk/student/package/1",
        platform: "maths",
        pacingMode: "instant",
        targetDurationMinutes: 0,
        questions: [{ id: "q1", prompt: "What is 6 + 6?" }]
      },
      {
        solver,
        browser: {
          navigate: async () => undefined,
          submitAnswer: async (qId) => {
            submitted.push(qId);
            return { questionId: qId, submitted: true, verifiedCorrect: true };
          },
          advanceToNextQuestion: async () => {
            step++;
            return step === 1 ? [{ id: "q2", prompt: "What is 7 + 5?" }] : [];
          }
        }
      }
    );

    expect(submitted).toEqual(["q1", "q2"]);
    expect(result.solvedCount).toBe(2);
    expect(result.verifiedCount).toBe(2);
  });
});
