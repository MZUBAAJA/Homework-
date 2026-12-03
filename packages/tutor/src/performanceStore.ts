import type { HomeworkAttemptRecord } from "@openstudy/core";

export interface TopicSummary {
  subject: string;
  topic: string;
  attempts: number;
  struggles: number;
  priorityScore: number;
}

export class PerformanceStore {
  private readonly records: HomeworkAttemptRecord[] = [];

  recordAttempt(attempt: HomeworkAttemptRecord): void {
    this.records.push(attempt);
  }

  getUserAttempts(userId: string): HomeworkAttemptRecord[] {
    return this.records.filter((r) => r.userId === userId);
  }

  /**
   * Ranks topics by how much the student struggled or encountered them,
   * surfacing the most important topics to revise and test.
   */
  getImportantTopics(userId: string, limit = 5): TopicSummary[] {
    const map = new Map<string, TopicSummary>();

    for (const rec of this.getUserAttempts(userId)) {
      const key = `${rec.subject}::${rec.topic}`;
      const existing = map.get(key) ?? {
        subject: rec.subject,
        topic: rec.topic,
        attempts: 0,
        struggles: 0,
        priorityScore: 0
      };
      existing.attempts++;
      if (!rec.correctOnFirstTry || rec.neededCorrection) {
        existing.struggles++;
      }
      existing.priorityScore = existing.struggles * 3 + existing.attempts;
      map.set(key, existing);
    }

    return [...map.values()]
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, limit);
  }

  exportState(): HomeworkAttemptRecord[] {
    return [...this.records];
  }

  loadState(items: HomeworkAttemptRecord[]): void {
    this.records.length = 0;
    this.records.push(...items);
  }
}
