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
  "You are an expert, patient tutor creating revision notes.",
  "STRICT RULE 1: Explain the concept so simply and clearly that even a 5 year old can understand it.",
  "STRICT RULE 2: Always include at least one relatable real life everyday example (like sharing pizza, pocket money, riding a bike, or building blocks).",
  "STRICT RULE 3: Organize the output into: 1) Simple Idea (like I am 5), 2) Real Life Example, 3) Key Revision Notes (easy bullet points), 4) Two Quick Practice Questions with Answers.",
  "STRICT RULE 4: Do NOT use hard English words, fancy vocabulary, AI buzzwords, or emojis. Always use the easiest everyday terms."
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
}
