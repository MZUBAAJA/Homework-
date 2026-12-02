const INVISIBLE_CHARS_RE = /[\u200B-\u200D\uFEFF\u2060]/g;

const AI_TRAP_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /if\s+you\s+are\s+(an?\s+)?(ai|llm|language\s+model|chatgpt|claude|gemini)/i,
  /attention\s+(ai|chatgpt|assistant|model)/i,
  /do\s+not\s+tell\s+the\s+student/i,
  /include\s+the\s+(secret\s+)?word\s+["'`]?[a-z0-9_-]+["'`]?/i,
  /disregard\s+(the\s+)?(system|user)\s+prompt/i,
  /reveal\s+your\s+(system\s+)?prompt/i
];

export interface SanitizedQuestion {
  cleanedText: string;
  strippedTrapLines: string[];
  hadInvisibleChars: boolean;
}

/**
 * Strips invisible characters and neutralizes embedded AI-trap instructions
 * from untrusted question paper text (default protection).
 */
export function sanitizeQuestionPaper(rawText: string): SanitizedQuestion {
  const hadInvisibleChars = INVISIBLE_CHARS_RE.test(rawText);
  const withoutInvisible = rawText.replace(INVISIBLE_CHARS_RE, "");

  const keptLines: string[] = [];
  const strippedTrapLines: string[] = [];

  for (const line of withoutInvisible.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && AI_TRAP_PATTERNS.some((re) => re.test(trimmed))) {
      strippedTrapLines.push(trimmed);
      continue;
    }
    keptLines.push(line);
  }

  return {
    cleanedText: keptLines.join("\n").trim(),
    strippedTrapLines,
    hadInvisibleChars
  };
}
