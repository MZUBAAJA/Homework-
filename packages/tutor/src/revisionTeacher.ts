import type { FleetClient } from "@openstudy/token-fleet";
import type { PerformanceStore, TopicSummary } from "./performanceStore.js";

export interface TeachRevisionOptions {
  userId: string;
  chosenTopic?: string;
  chapterName?: string;
  referenceUrl?: string;
  gradeOrClass?: string;
}

export interface RevisionLesson {
  subject: string;
  topic: string;
  importantTopics: TopicSummary[];
  lessonText: string;
}

export const STRICT_REVISION_SYSTEM_PROMPT = [
  "You are an elite GCSE, A-Level, and KS3 subject specialist tutor.",
  "ACCURACY RULE 1: Verify every formula, unit, balanced equation, definition, and calculation step-by-step before outputting. Never guess or fabricate facts.",
  "ACCURACY RULE 2: Align strictly to official exam-board mark schemes and clear pedagogical logic.",
  "CLARITY RULE 3: Explain simply with at least one concrete everyday example, then give concise high-yield revision bullets and 2 active-recall practice questions with full worked answers.",
  "STYLE RULE 4: Do NOT use emojis, AI buzzwords, or unnecessary filler. Use direct, accurate, student-friendly language."
].join("\n");

export class RevisionTeacher {
  constructor(
    private readonly fleet: FleetClient,
    private readonly store: PerformanceStore
  ) {}

  async teachImportantTopic(
    userIdOrOpts: string | TeachRevisionOptions,
    legacyChosenTopic?: string
  ): Promise<RevisionLesson> {
    const opts: TeachRevisionOptions =
      typeof userIdOrOpts === "string"
        ? { userId: userIdOrOpts, chosenTopic: legacyChosenTopic }
        : userIdOrOpts;

    const importantTopics = this.store.getImportantTopics(opts.userId, 5);
    const target =
      (opts.chosenTopic
        ? importantTopics.find((t) => t.topic.toLowerCase() === opts.chosenTopic!.toLowerCase())
        : undefined) ??
      importantTopics[0] ?? {
        subject: "General",
        topic: opts.chosenTopic ?? opts.chapterName ?? "Core Fundamentals",
        attempts: 0,
        struggles: 0,
        priorityScore: 0
      };

    const topicLabel = opts.chosenTopic ?? target.topic;

    const res = await this.fleet.generate({
      task: "humanized_writing",
      messages: [
        { role: "system", content: STRICT_REVISION_SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `Subject: ${target.subject}`,
            opts.gradeOrClass ? `Grade / Class: ${opts.gradeOrClass}` : "",
            `Topic to teach: ${topicLabel}`,
            opts.chapterName ? `Chapter: ${opts.chapterName}` : "",
            opts.referenceUrl ? `Student reference link: ${opts.referenceUrl}` : "",
            `Past homework scan -> attempts: ${target.attempts}, areas needing correction: ${target.struggles}.`
          ]
            .filter(Boolean)
            .join("\n")
        }
      ]
    });

    return {
      subject: target.subject,
      topic: topicLabel,
      importantTopics,
      lessonText: res.text.trim()
    };
  }

  /**
   * Answers follow-up questions inside an interactive Discord or Website revision session.
   */
  async askFollowUp(options: {
    userId: string;
    topic: string;
    question: string;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
    gradeOrClass?: string;
  }): Promise<{ reply: string; topic: string }> {
    const cleanTopic = options.topic.trim().slice(0, 120) || "General Revision";
    const cleanQuestion = options.question.trim().slice(0, 800);
    const recentHistory = (options.history ?? []).slice(-8).map((m) => ({
      role: m.role,
      content: m.content.slice(0, 1000)
    }));

    const res = await this.fleet.generate({
      task: "reasoning_math",
      messages: [
        {
          role: "system",
          content: [
            STRICT_REVISION_SYSTEM_PROMPT,
            `Active revision topic: ${cleanTopic}.`,
            options.gradeOrClass ? `Level / Exam Board: ${options.gradeOrClass}.` : "",
            "Answer the student's follow-up question accurately with step-by-step logic, then end with one short active-recall check question."
          ]
            .filter(Boolean)
            .join("\n")
        },
        ...recentHistory,
        { role: "user", content: cleanQuestion }
      ]
    });

    return { reply: res.text.trim(), topic: cleanTopic };
  }
}
