import crypto from "node:crypto";
import type { FleetClient } from "@openstudy/token-fleet";
import type { PerformanceStore } from "./performanceStore.js";

export type FlashcardRating = 0 | 1 | 2 | 3; // 0=Again, 1=Hard, 2=Good, 3=Easy

export interface Flashcard {
  id: string;
  userId: string;
  subject: string;
  topic: string;
  front: string;
  back: string;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAt: number;
  createdAt: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * SM-2 spaced repetition scheduler: computes next review interval & ease factor.
 */
export function applySm2Review(card: Flashcard, rating: FlashcardRating, now = Date.now()): Flashcard {
  const qMap: Record<FlashcardRating, number> = { 0: 1, 1: 3, 2: 4, 3: 5 };
  const q = qMap[rating];

  let repetitions = card.repetitions;
  let intervalDays = card.intervalDays;
  let easeFactor = card.easeFactor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  if (easeFactor < 1.3) easeFactor = 1.3;

  if (rating === 0) {
    repetitions = 0;
    intervalDays = 0;
  } else {
    repetitions++;
    if (repetitions === 1) intervalDays = 1;
    else if (repetitions === 2) intervalDays = 6;
    else intervalDays = Math.round(intervalDays * easeFactor);
  }

  return {
    ...card,
    easeFactor: Number(easeFactor.toFixed(2)),
    intervalDays,
    repetitions,
    nextReviewAt: rating === 0 ? now + 60_000 : now + intervalDays * DAY_MS
  };
}

export class FlashcardManager {
  private readonly cards = new Map<string, Flashcard>();

  constructor(
    private readonly store: PerformanceStore,
    private readonly fleet?: FleetClient
  ) {}

  addCard(userId: string, subject: string, topic: string, front: string, back: string, now = Date.now()): Flashcard {
    const card: Flashcard = {
      id: crypto.randomUUID().slice(0, 10),
      userId,
      subject,
      topic,
      front: front.trim(),
      back: back.trim(),
      easeFactor: 2.5,
      intervalDays: 0,
      repetitions: 0,
      nextReviewAt: now,
      createdAt: now
    };
    this.cards.set(card.id, card);
    return card;
  }

  listUserCards(userId: string): Flashcard[] {
    return [...this.cards.values()].filter((c) => c.userId === userId);
  }

  getDueCards(userId: string, now = Date.now()): Flashcard[] {
    return this.listUserCards(userId)
      .filter((c) => c.nextReviewAt <= now)
      .sort((a, b) => a.nextReviewAt - b.nextReviewAt);
  }

  reviewCard(userId: string, cardId: string, rating: FlashcardRating, now = Date.now()): Flashcard | null {
    const existing = this.cards.get(cardId);
    if (!existing || existing.userId !== userId) return null;
    const updated = applySm2Review(existing, rating, now);
    this.cards.set(cardId, updated);
    return updated;
  }

  async generateForUser(userId: string, topicOverride?: string, count = 4): Promise<Flashcard[]> {
    const important = this.store.getImportantTopics(userId, 3);
    const subject = important[0]?.subject ?? "General";
    const topic = topicOverride?.trim() || important[0]?.topic || "Core Revision";

    if (this.fleet) {
      try {
        const res = await this.fleet.generate({
          task: "fast_mcq",
          messages: [
            {
              role: "system",
              content:
                'Return valid JSON only: {"cards":[{"front":"...","back":"..."}]}. Keep front short and back easy to remember.'
            },
            {
              role: "user",
              content: `Create ${count} active-recall flashcards for Subject: ${subject}, Topic: ${topic}.`
            }
          ]
        });
        const cleaned = res.text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        const parsed = JSON.parse(cleaned) as { cards?: Array<{ front: string; back: string }> };
        if (Array.isArray(parsed.cards) && parsed.cards.length > 0) {
          return parsed.cards.map((c) => this.addCard(userId, subject, topic, c.front, c.back));
        }
      } catch {
        // Fall through to deterministic homework-derived cards
      }
    }

    const attempts = this.store.getUserAttempts(userId).slice(0, count);
    if (attempts.length > 0) {
      return attempts.map((a) =>
        this.addCard(
          userId,
          a.subject,
          a.topic,
          a.questionPrompt,
          `Review key steps for ${a.topic} (${a.subject}).`
        )
      );
    }

    return [
      this.addCard(
        userId,
        subject,
        topic,
        `What is the main idea behind ${topic}?`,
        `Write the key rule and one real-life example for ${topic}.`
      )
    ];
  }

  exportState(): Flashcard[] {
    return [...this.cards.values()];
  }

  loadState(items: Flashcard[]): void {
    this.cards.clear();
    for (const c of items) this.cards.set(c.id, c);
  }
}
