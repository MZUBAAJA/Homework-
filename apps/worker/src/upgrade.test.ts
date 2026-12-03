import { describe, expect, it, vi } from "vitest";
import { KeyPool, FleetClient } from "@openstudy/token-fleet";
import { HomeworkSolver } from "@openstudy/solver";
import {
  detectPlatformFromUrl,
  inferLoginTypeFromEmail,
  runUrlHomeworkJob,
  SchoolDiscoveryService
} from "./index.js";

describe("SchoolDiscoveryService & Login Inference", () => {
  it("resolves schools from Sparx directory and caches results", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        schools: [
          {
            name: "Oakwood Academy",
            town: "London",
            postcode: "SW1A 1AA",
            website: "https://oakwood.sch.uk",
            url: "https://www.sparxmaths.uk/student/"
          }
        ]
      })
    })) as unknown as typeof fetch;

    const svc = new SchoolDiscoveryService({ fetchImpl: fetchMock });
    const first = await svc.searchSchools("Oakwood", "maths");
    expect(first[0]?.name).toBe("Oakwood Academy");
    expect(first[0]?.source).toBe("sparx_directory");

    const second = await svc.searchSchools("Oakwood", "maths");
    expect(second[0]?.source).toBe("cache");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to webSearch for school website discovery", async () => {
    const fetchFail = vi.fn(async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
    const svc = new SchoolDiscoveryService({
      fetchImpl: fetchFail,
      webSearch: async () => ["Official site https://stmarks.edu.uk student portal"]
    });
    const best = await svc.resolveBestMatch("St Marks", "seneca");
    expect(best?.website).toBe("https://stmarks.edu.uk");
    expect(best?.source).toBe("web_search");
  });

  it("infers Google/Microsoft SSO from email domain", () => {
    expect(inferLoginTypeFromEmail("student@gmail.com")).toBe("google");
    expect(inferLoginTypeFromEmail("student@outlook.com")).toBe("microsoft");
    expect(inferLoginTypeFromEmail("student123", "normal")).toBe("normal");
  });
});

describe("Seneca detection & Closed-loop Checkpoint Worker", () => {
  it("detects Seneca URLs", () => {
    expect(detectPlatformFromUrl("https://app.senecalearning.com/classroom/course/123")).toBe("seneca");
  });

  it("resumes from checkpoint and records native verification results", async () => {
    const pool = new KeyPool();
    const solver = new HomeworkSolver(new FleetClient(pool));
    const submittedIds: string[] = [];

    const browser = {
      navigate: async () => undefined,
      submitAnswer: async (qId: string) => {
        submittedIds.push(qId);
        return {
          questionId: qId,
          submitted: true,
          verifiedCorrect: qId !== "q2",
          feedbackText: qId === "q2" ? "Try again" : "Correct!"
        };
      }
    };

    const checkpoints: number[] = [];
    const result = await runUrlHomeworkJob(
      {
        jobId: "job-chk-1",
        homeworkUrl: "https://app.senecalearning.com/assignment/1",
        platform: "seneca",
        pacingMode: "instant",
        targetDurationMinutes: 0,
        startFromQuestionIndex: 1,
        questions: [
          { id: "q1", prompt: "What is 1 + 1?" },
          { id: "q2", prompt: "What is 2 + 2?" },
          { id: "q3", prompt: "What is 3 + 3?" }
        ]
      },
      {
        solver,
        browser,
        onCheckpoint: (idx) => {
          checkpoints.push(idx);
        }
      }
    );

    expect(submittedIds).toEqual(["q2", "q3"]);
    expect(checkpoints).toEqual([2, 3]);
    expect(result.solvedCount).toBe(2);
    expect(result.verifiedCount).toBe(1);
    expect(result.failedQuestionIds).toEqual(["q2"]);
  });

  it("executes fake_time mode with jittered server-side delays and simulated engagement", async () => {
    const pool = new KeyPool();
    const solver = new HomeworkSolver(new FleetClient(pool));
    const simulatedAdvances: number[] = [];
    const sleeps: number[] = [];

    const result = await runUrlHomeworkJob(
      {
        jobId: "job-fake-1",
        homeworkUrl: "https://www.sparxmaths.uk/student/",
        platform: "maths",
        pacingMode: "fake_time",
        targetDurationMinutes: 30,
        questions: [
          { id: "q1", prompt: "What is 5 + 5?" },
          { id: "q2", prompt: "What is 6 + 6?" }
        ]
      },
      {
        solver,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        browser: {
          navigate: async () => undefined,
          submitAnswer: async (qId) => ({ questionId: qId, submitted: true, verifiedCorrect: true }),
          advanceSimulatedTime: async (ms) => {
            simulatedAdvances.push(ms);
          }
        }
      }
    );

    expect(result.solvedCount).toBe(2);
    expect(simulatedAdvances).toEqual([900_000, 900_000]);
    expect(sleeps.length).toBe(2);
    expect(sleeps.every((ms) => ms >= 2_250 && ms <= 18_000)).toBe(true);
  });
});
