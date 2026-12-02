import type { GeneratedPaperQuestion, GeneratedQuestionPaper } from "@openstudy/core";
import type { FleetClient } from "@openstudy/token-fleet";
import type { PerformanceStore } from "./performanceStore.js";

export interface WebSearchSnippet {
  title: string;
  url: string;
  snippet: string;
}

export type WebSearchFn = (query: string) => Promise<WebSearchSnippet[]>;

export interface GeneratePaperOptions {
  userId: string;
  subject?: string;
  gradeOrClass?: string;
  schoolName?: string;
  chapters?: string[];
  questionCount?: number;
  examBoard?: string;
  previousTestNotes?: string;
}

export interface SchoolPrepPaperResult extends GeneratedQuestionPaper {
  gradeOrClass: string;
  schoolName?: string;
  sourceScope: "exact_school" | "nearby_schools_fallback" | "homework_synthesis";
  matchedSources: WebSearchSnippet[];
}

export interface SampleExamPaperResult extends GeneratedQuestionPaper {
  mode: "full_exam";
  gradeOrClass: string;
  timeAllowedMinutes: number;
  instructions: string[];
  sections: Array<{
    name: string;
    questions: GeneratedPaperQuestion[];
  }>;
}

export const STRICT_PAPER_SYSTEM_PROMPT = [
  "You are a senior exam-board paper setter creating realistic preparatory and sample exam papers.",
  "STRICT RULE 1: Match the exact grade/class difficulty, syllabus chapters, and mark allocation style.",
  "STRICT RULE 2: Prioritize topics where the student struggled in previous homework or tests.",
  "STRICT RULE 3: Every question must have a clear, accurate mark scheme with step-by-step method marks.",
  "STRICT RULE 4: Output valid JSON only with no markdown code fences."
].join("\n");

export class QuestionPaperGenerator {
  constructor(
    private readonly fleet: FleetClient,
    private readonly store: PerformanceStore,
    private readonly webSearch?: WebSearchFn
  ) {}

  private resolveFocusTopics(options: GeneratePaperOptions): { subject: string; focusTopics: string[] } {
    const topTopics = this.store.getImportantTopics(options.userId, 5);
    const filtered = options.subject
      ? topTopics.filter((t) => t.subject.toLowerCase() === options.subject!.toLowerCase())
      : topTopics;

    const chapterList = options.chapters?.filter((c) => c.trim().length > 0) ?? [];
    const fromHw = filtered.map((t) => t.topic);
    const focusTopics = [...new Set([...chapterList, ...fromHw])];
    if (focusTopics.length === 0) focusTopics.push("Core Syllabus Topics");

    const subject = options.subject ?? filtered[0]?.subject ?? "Mixed";
    return { subject, focusTopics };
  }

  /**
   * Backward-compatible entry point.
   */
  async generateFromPerformance(options: GeneratePaperOptions): Promise<GeneratedQuestionPaper> {
    return this.generateSchoolPrepPaper(options);
  }

  /**
   * Searches for preparatory papers from the student's exact school first;
   * if none are found, falls back to nearby schools of the same grade/class by topic & chapter.
   */
  async generateSchoolPrepPaper(options: GeneratePaperOptions): Promise<SchoolPrepPaperResult> {
    const count = Math.min(Math.max(options.questionCount ?? 5, 1), 20);
    const { subject, focusTopics } = this.resolveFocusTopics(options);
    const gradeOrClass = options.gradeOrClass?.trim() || "GCSE / Year 10";

    let sourceScope: SchoolPrepPaperResult["sourceScope"] = "homework_synthesis";
    let matchedSources: WebSearchSnippet[] = [];

    if (this.webSearch) {
      if (options.schoolName?.trim()) {
        const exactQuery = `"${options.schoolName.trim()}" "${gradeOrClass}" "${subject}" question paper ${focusTopics.slice(0, 2).join(" ")}`;
        const exactHits = await this.webSearch(exactQuery).catch(() => []);
        if (exactHits.length > 0) {
          sourceScope = "exact_school";
          matchedSources = exactHits.slice(0, 5);
        }
      }

      if (matchedSources.length === 0) {
        const nearbyQuery = `"${gradeOrClass}" "${subject}" question paper "${focusTopics.slice(0, 3).join('" "')}"`;
        const nearbyHits = await this.webSearch(nearbyQuery).catch(() => []);
        if (nearbyHits.length > 0) {
          sourceScope = "nearby_schools_fallback";
          matchedSources = nearbyHits.slice(0, 5);
        }
      }
    }

    const sourceSummary =
      matchedSources.length > 0
        ? matchedSources.map((s) => `- ${s.title}: ${s.snippet}`).join("\n")
        : "No external school paper snippets found; synthesize from syllabus & past homework.";

    const res = await this.fleet.generate({
      task: "reasoning_math",
      messages: [
        {
          role: "system",
          content: `${STRICT_PAPER_SYSTEM_PROMPT}\nJSON schema: {"questions":[{"number":1,"topic":"...","marks":4,"question":"...","markScheme":"..."}]}`
        },
        {
          role: "user",
          content: [
            `Create a ${count}-question preparatory exam paper.`,
            `Subject: ${subject}`,
            `Grade/Class: ${gradeOrClass}`,
            options.schoolName ? `School: ${options.schoolName}` : "",
            options.examBoard ? `Exam Board: ${options.examBoard}` : "",
            `Topics & Chapters: ${focusTopics.join(", ")}`,
            options.previousTestNotes ? `Previous test feedback: ${options.previousTestNotes}` : "",
            `Reference snippets (${sourceScope}):\n${sourceSummary}`
          ]
            .filter(Boolean)
            .join("\n")
        }
      ]
    });

    const questions = this.parseQuestions(res.text, focusTopics[0] ?? "Revision");
    const totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);

    return {
      title: `${options.schoolName ? `${options.schoolName} - ` : ""}${subject} (${gradeOrClass}) Prep Paper`,
      subject,
      gradeOrClass,
      schoolName: options.schoolName,
      focusTopics,
      totalMarks,
      questions,
      generatedAt: Date.now(),
      sourceScope,
      matchedSources
    };
  }

  /**
   * Generates a full exam-mode sample paper with Section A, Section B, Section C,
   * time limit, exam instructions, and full mark scheme.
   */
  async generateSampleExamPaper(options: GeneratePaperOptions): Promise<SampleExamPaperResult> {
    const { subject, focusTopics } = this.resolveFocusTopics(options);
    const gradeOrClass = options.gradeOrClass?.trim() || "GCSE / Year 10";

    const res = await this.fleet.generate({
      task: "reasoning_math",
      messages: [
        {
          role: "system",
          content: `${STRICT_PAPER_SYSTEM_PROMPT}\nJSON schema: {"timeAllowedMinutes":60,"instructions":["Answer all questions."],"sections":[{"name":"Section A - Short Answer","questions":[{"number":1,"topic":"...","marks":2,"question":"...","markScheme":"..."}]}]}`
        },
        {
          role: "user",
          content: [
            `Create a FULL EXAM-MODE sample paper.`,
            `Subject: ${subject}`,
            `Grade/Class: ${gradeOrClass}`,
            options.examBoard ? `Exam Board: ${options.examBoard}` : "",
            `Topics & Chapters (including past homework struggles): ${focusTopics.join(", ")}`,
            options.previousTestNotes ? `Previous test notes: ${options.previousTestNotes}` : "",
            "Include Section A (Short/MCQ), Section B (Structured), and Section C (Extended Response)."
          ]
            .filter(Boolean)
            .join("\n")
        }
      ]
    });

    let timeAllowedMinutes = 60;
    let instructions = ["Answer all questions.", "Show all working clearly."];
    let sections: SampleExamPaperResult["sections"] = [];

    try {
      const cleaned = res.text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned) as Partial<SampleExamPaperResult>;
      if (typeof parsed.timeAllowedMinutes === "number") timeAllowedMinutes = parsed.timeAllowedMinutes;
      if (Array.isArray(parsed.instructions)) instructions = parsed.instructions;
      if (Array.isArray(parsed.sections)) sections = parsed.sections;
    } catch {
      sections = [
        {
          name: "Section A - Exam Questions",
          questions: this.parseQuestions(res.text, focusTopics[0] ?? "Revision")
        }
      ];
    }

    const flatQuestions = sections.flatMap((s) => s.questions);
    const totalMarks = flatQuestions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);

    return {
      mode: "full_exam",
      title: `${subject} (${gradeOrClass}) Full Sample Exam Paper`,
      subject,
      gradeOrClass,
      timeAllowedMinutes,
      instructions,
      sections,
      focusTopics,
      totalMarks,
      questions: flatQuestions,
      generatedAt: Date.now()
    };
  }

  private parseQuestions(rawText: string, fallbackTopic: string): GeneratedPaperQuestion[] {
    try {
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned) as { questions?: GeneratedPaperQuestion[] };
      if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
        return parsed.questions;
      }
    } catch {
      // Fallback below
    }
    return [
      {
        number: 1,
        topic: fallbackTopic,
        marks: 4,
        question: rawText.trim(),
        markScheme: "Award marks for clear method and accurate final answer."
      }
    ];
  }
}
