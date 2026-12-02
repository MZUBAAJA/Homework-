import type { ProviderId, RankedModel, TaskKind } from "@openstudy/core";

export const DEFAULT_MODEL_RANKINGS: Record<TaskKind, RankedModel[]> = {
  reasoning_math: [
    { provider: "openai", model: "o3-mini", tier: "S", rank: 1 },
    { provider: "nvidia", model: "deepseek-ai/deepseek-r1", tier: "S", rank: 2 },
    { provider: "gemini", model: "gemini-2.5-pro", tier: "S", rank: 3 },
    { provider: "groq", model: "deepseek-r1-distill-llama-70b", tier: "A", rank: 4 },
    { provider: "nvidia", model: "qwen/qwen2.5-72b-instruct", tier: "A", rank: 5 },
    { provider: "openai", model: "gpt-4o", tier: "A", rank: 6, supportsVision: true },
    { provider: "gemini", model: "gemini-2.5-flash", tier: "B", rank: 7, supportsVision: true },
    { provider: "groq", model: "llama-3.3-70b-versatile", tier: "B", rank: 8 }
  ],
  humanized_writing: [
    { provider: "openai", model: "gpt-4o", tier: "S", rank: 1, supportsVision: true },
    { provider: "gemini", model: "gemini-2.5-pro", tier: "S", rank: 2 },
    { provider: "nvidia", model: "meta/llama-3.1-405b-instruct", tier: "S", rank: 3 },
    { provider: "groq", model: "llama-3.3-70b-versatile", tier: "A", rank: 4 },
    { provider: "nvidia", model: "qwen/qwen2.5-72b-instruct", tier: "A", rank: 5 },
    { provider: "gemini", model: "gemini-2.5-flash", tier: "B", rank: 6, supportsVision: true },
    { provider: "openai", model: "gpt-4o-mini", tier: "B", rank: 7, supportsVision: true }
  ],
  fast_mcq: [
    { provider: "groq", model: "llama-3.3-70b-versatile", tier: "S", rank: 1 },
    { provider: "gemini", model: "gemini-2.5-flash", tier: "S", rank: 2, supportsVision: true },
    { provider: "openai", model: "gpt-4o-mini", tier: "A", rank: 3, supportsVision: true },
    { provider: "nvidia", model: "meta/llama-3.1-70b-instruct", tier: "A", rank: 4 },
    { provider: "groq", model: "llama-3.1-8b-instant", tier: "B", rank: 5 }
  ],
  vision_ocr: [
    { provider: "gemini", model: "gemini-2.5-flash", tier: "S", rank: 1, supportsVision: true },
    { provider: "openai", model: "gpt-4o", tier: "S", rank: 2, supportsVision: true },
    { provider: "gemini", model: "gemini-2.5-pro", tier: "A", rank: 3, supportsVision: true },
    { provider: "openai", model: "gpt-4o-mini", tier: "B", rank: 4, supportsVision: true },
    { provider: "nvidia", model: "meta/llama-3.2-90b-vision-instruct", tier: "B", rank: 5, supportsVision: true }
  ]
};

export function getRankedModels(
  task: TaskKind,
  options?: {
    customRankings?: Partial<Record<TaskKind, RankedModel[]>>;
    allowedProviders?: ProviderId[];
  }
): RankedModel[] {
  const list = options?.customRankings?.[task] ?? DEFAULT_MODEL_RANKINGS[task];
  const filtered = options?.allowedProviders
    ? list.filter((m) => options.allowedProviders!.includes(m.provider))
    : list;
  return [...filtered].sort((a, b) => a.rank - b.rank);
}
