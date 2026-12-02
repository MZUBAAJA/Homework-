import { describe, expect, it } from "vitest";
import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import { FlashcardManager } from "./flashcards.js";
import { QuestionPaperGenerator } from "./paperGenerator.js";
import { PerformanceStore } from "./performanceStore.js";
import { RevisionTeacher } from "./revisionTeacher.js";

describe("PerformanceStore, RevisionTeacher & QuestionPaperGenerator", () => {
  it("ranks struggled homework topics highest and generates tailored revision + question paper", async () => {
    const store = new PerformanceStore();
    store.recordAttempt({
      id: "1",
      userId: "u1",
      platform: "maths",
      subject: "Maths",
      topic: "Linear Equations",
      questionPrompt: "Solve 2x = 6",
      correctOnFirstTry: true,
      neededCorrection: false,
      timestamp: 100
    });
    store.recordAttempt({
      id: "2",
      userId: "u1",
      platform: "maths",
      subject: "Maths",
      topic: "Quadratic Factorisation",
      questionPrompt: "Factorise x^2 + 5x + 6",
      correctOnFirstTry: false,
      neededCorrection: true,
      timestamp: 200
    });

    const important = store.getImportantTopics("u1");
    expect(important[0]?.topic).toBe("Quadratic Factorisation");

    const pool = new KeyPool();
    pool.addKey("openai", "sk-test");
    const fleet = new FleetClient(pool, {
      fetchImpl: async (_url, init) => {
        const body = String(init?.body ?? "");
        const isPaper = body.includes("Output valid JSON only");
        const content = isPaper
          ? JSON.stringify({
              questions: [
                {
                  number: 1,
                  topic: "Quadratic Factorisation",
                  marks: 3,
                  question: "Factorise x^2 + 7x + 12",
                  markScheme: "(x + 3)(x + 4)"
                }
              ]
            })
          : "Core idea: Find two numbers that multiply to c and add to b.";
        return new Response(
          JSON.stringify({ choices: [{ message: { content } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const teacher = new RevisionTeacher(fleet, store);
    const lesson = await teacher.teachImportantTopic("u1");
    expect(lesson.topic).toBe("Quadratic Factorisation");
    expect(lesson.lessonText).toContain("Core idea");

    const generator = new QuestionPaperGenerator(fleet, store);
    const paper = await generator.generateFromPerformance({ userId: "u1", subject: "Maths", questionCount: 1 });
    expect(paper.focusTopics).toContain("Quadratic Factorisation");
    expect(paper.totalMarks).toBe(3);
    expect(paper.questions[0]?.question).toContain("x^2 + 7x + 12");
  });

  it("falls back to nearby schools by grade & chapter when exact school has no search hits, and builds full exam sample paper", async () => {
    const store = new PerformanceStore();
    const pool = new KeyPool();
    pool.addKey("openai", "sk-test");
    const fleet = new FleetClient(pool, {
      fetchImpl: async (_url, init) => {
        const body = String(init?.body ?? "");
        const isSample = body.includes("FULL EXAM-MODE");
        const content = isSample
          ? JSON.stringify({
              timeAllowedMinutes: 90,
              instructions: ["Answer all questions."],
              sections: [
                {
                  name: "Section A - Short Answer",
                  questions: [{ number: 1, topic: "Algebra", marks: 2, question: "Simplify 2a + 3a", markScheme: "5a" }]
                },
                {
                  name: "Section B - Structured",
                  questions: [{ number: 2, topic: "Quadratics", marks: 4, question: "Solve x^2 - 9 = 0", markScheme: "x = 3 or -3" }]
                }
              ]
            })
          : JSON.stringify({
              questions: [
                { number: 1, topic: "Quadratics", marks: 4, question: "Solve x^2 + 5x + 6 = 0", markScheme: "x = -2, -3" }
              ]
            });
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    const queries: string[] = [];
    const gen = new QuestionPaperGenerator(fleet, store, async (q) => {
      queries.push(q);
      // Exact school returns empty; nearby school fallback returns a match
      if (q.includes("Lake Road Academy")) return [];
      return [{ title: "Nearby Grammar School Year 10 Paper", url: "https://example.org/y10", snippet: "Quadratics Q1" }];
    });

    const prep = await gen.generateSchoolPrepPaper({
      userId: "u2",
      schoolName: "Lake Road Academy",
      gradeOrClass: "Year 10",
      subject: "Maths",
      chapters: ["Quadratics"]
    });
    expect(queries.length).toBe(2);
    expect(prep.sourceScope).toBe("nearby_schools_fallback");
    expect(prep.matchedSources.length).toBe(1);

    const sample = await gen.generateSampleExamPaper({
      userId: "u2",
      gradeOrClass: "Year 10",
      subject: "Maths",
      chapters: ["Algebra", "Quadratics"]
    });
    expect(sample.mode).toBe("full_exam");
    expect(sample.timeAllowedMinutes).toBe(90);
    expect(sample.sections.length).toBe(2);
    expect(sample.totalMarks).toBe(6);
  });

  it("generates profile flashcards from homework and schedules reviews via SM-2", async () => {
    const store = new PerformanceStore();
    store.recordAttempt({
      id: "hw-1",
      userId: "u-fc",
      platform: "science",
      subject: "Biology",
      topic: "Osmosis",
      questionPrompt: "What is osmosis?",
      correctOnFirstTry: false,
      neededCorrection: true,
      timestamp: 100
    });

    const mgr = new FlashcardManager(store);
    const created = await mgr.generateForUser("u-fc");
    expect(created.length).toBe(1);
    expect(created[0]?.topic).toBe("Osmosis");

    const now = Date.now() + 1_000;
    expect(mgr.getDueCards("u-fc", now).length).toBe(1);

    const reviewed = mgr.reviewCard("u-fc", created[0]!.id, 2, now)!; // Good -> 1 day
    expect(reviewed.intervalDays).toBe(1);
    expect(mgr.getDueCards("u-fc", now + 1000).length).toBe(0);
    expect(mgr.getDueCards("u-fc", now + 2 * 86_400_000).length).toBe(1);
  });
});
