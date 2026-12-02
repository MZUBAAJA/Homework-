import type { ProviderId, RankedModel, TaskKind } from "@openstudy/core";
import type { KeyPool } from "./keyPool.js";
import { getRankedModels } from "./modelRanking.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface FleetGenerateRequest {
  task: TaskKind;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  allowedProviders?: ProviderId[];
  customRankings?: Partial<Record<TaskKind, RankedModel[]>>;
}

export interface FleetGenerateResponse {
  text: string;
  provider: ProviderId;
  model: string;
  keyId: string;
  latencyMs: number;
  attempts: number;
}

export type FetchLike = typeof fetch;

const OPENAI_COMPAT_BASE_URL: Record<Exclude<ProviderId, "gemini">, string> = {
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1",
  nvidia: "https://integrate.api.nvidia.com/v1"
};

export class FleetExhaustedError extends Error {
  constructor(message: string, public readonly attempts: number) {
    super(message);
    this.name = "FleetExhaustedError";
  }
}

export class FleetClient {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(
    private readonly pool: KeyPool,
    options?: { fetchImpl?: FetchLike; now?: () => number }
  ) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.now = options?.now ?? (() => Date.now());
  }

  async generate(req: FleetGenerateRequest): Promise<FleetGenerateResponse> {
    const candidates = getRankedModels(req.task, {
      allowedProviders: req.allowedProviders,
      customRankings: req.customRankings
    });

    let attempts = 0;
    const errors: string[] = [];

    for (const candidate of candidates) {
      // Try every currently active key for this provider before falling back to the next ranked model.
      while (true) {
        const now = this.now();
        const key = this.pool.acquire(candidate.provider, now);
        if (!key) break;

        attempts++;
        const started = this.now();
        try {
          const text = await this.callProvider(candidate.provider, candidate.model, key.apiKey, req);
          const latencyMs = Math.max(1, this.now() - started);
          this.pool.markSuccess(key.id, latencyMs);
          return {
            text,
            provider: candidate.provider,
            model: candidate.model,
            keyId: key.id,
            latencyMs,
            attempts
          };
        } catch (err) {
          if (err instanceof HttpStatusError) {
            if (err.status === 429) {
              this.pool.markRateLimited(
                key.id,
                {
                  retryAfterHeader: err.headers.get("retry-after"),
                  resetRequestsHeader: err.headers.get("x-ratelimit-reset-requests"),
                  resetTokensHeader: err.headers.get("x-ratelimit-reset-tokens"),
                  reason: `HTTP 429 (${candidate.model})`
                },
                this.now()
              );
              errors.push(`${candidate.provider}/${candidate.model}[${key.id}]: 429`);
              continue; // Immediately use next key in pool!
            }
            if (err.status === 401 || err.status === 403) {
              this.pool.markInvalid(key.id, `HTTP ${err.status}`);
              errors.push(`${candidate.provider}/${candidate.model}[${key.id}]: ${err.status}`);
              continue;
            }
            errors.push(`${candidate.provider}/${candidate.model}[${key.id}]: HTTP ${err.status}`);
            break;
          }
          errors.push(
            `${candidate.provider}/${candidate.model}[${key.id}]: ${err instanceof Error ? err.message : String(err)}`
          );
          break;
        }
      }
    }

    throw new FleetExhaustedError(
      `No active keys/models available for task "${req.task}". Tried ${attempts} call(s): ${errors.join("; ")}`,
      attempts
    );
  }

  private async callProvider(
    provider: ProviderId,
    model: string,
    apiKey: string,
    req: FleetGenerateRequest
  ): Promise<string> {
    if (provider === "gemini") {
      return this.callGemini(model, apiKey, req);
    }
    return this.callOpenAiCompat(OPENAI_COMPAT_BASE_URL[provider], model, apiKey, req);
  }

  private async callOpenAiCompat(
    baseUrl: string,
    model: string,
    apiKey: string,
    req: FleetGenerateRequest
  ): Promise<string> {
    const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: req.messages,
        temperature: req.temperature ?? 0.4,
        max_tokens: req.maxTokens ?? 1500
      })
    });

    if (!res.ok) {
      throw new HttpStatusError(res.status, res.headers);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
  }

  private async callGemini(
    model: string,
    apiKey: string,
    req: FleetGenerateRequest
  ): Promise<string> {
    const systemText = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }]
      }));

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        contents,
        generationConfig: {
          temperature: req.temperature ?? 0.4,
          maxOutputTokens: req.maxTokens ?? 1500
        }
      })
    });

    if (!res.ok) {
      throw new HttpStatusError(res.status, res.headers);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  }
}

class HttpStatusError extends Error {
  constructor(
    public readonly status: number,
    public readonly headers: Headers
  ) {
    super(`HTTP ${status}`);
  }
}
