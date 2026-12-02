import { describe, expect, it } from "vitest";
import { FleetClient, KeyPool } from "@senai/token-fleet";
import { HomeworkSolver } from "@senai/solver";
import { computePacingSchedule, detectPlatformFromUrl, runUrlHomeworkJob } from "./index.js";

describe("URL Homework Worker", () => {
  it("detects platform from URL and computes instant vs interval + 3m correction schedule", () => {
    expect(detectPlatformFromUrl("https://www.sparxmaths.uk/student/package")).toBe("maths");
    expect(detectPlatformFromUrl("https://app.educake.co.uk/quiz")).toBe("educake");

    expect(computePacingSchedule(5, "instant", 30)).toEqual({
      perQuestionDelayMs: 0,
      correctionDelayMs: 0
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

    expect(result).toEqual({ solvedCount: 2, correctedCount: 1 });
    expect(stages).toEqual(["navigating", "mistake_planted", "answering", "correcting", "completed"]);
    expect(submissions[submissions.length - 1]).toEqual({ id: "q1", answer: "x = 5" });
  });
});
