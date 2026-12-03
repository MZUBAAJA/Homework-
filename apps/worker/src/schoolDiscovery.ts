import type { LoginType, PlatformId, SchoolMatch } from "@openstudy/core";

export interface SchoolSearchOptions {
  fetchImpl?: typeof fetch;
  webSearch?: (query: string) => Promise<string[]>;
  timeoutMs?: number;
}

const SPARX_AUTH_ENDPOINTS: Partial<Record<PlatformId, string>> = {
  maths: "https://api.sparxmaths.uk/schools/search",
  reader: "https://api.sparxreader.com/schools/search",
  science: "https://api.sparxscience.com/schools/search"
};

/**
 * Infers likely SSO login type from a student's email domain when not explicitly chosen.
 */
export function inferLoginTypeFromEmail(emailOrUsername: string, fallback: LoginType = "normal"): LoginType {
  const lower = emailOrUsername.trim().toLowerCase();
  if (!lower.includes("@")) return fallback;
  const domain = lower.split("@")[1] ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "google";
  if (domain === "outlook.com" || domain === "hotmail.com" || domain === "live.com" || domain.endsWith(".onmicrosoft.com")) {
    return "microsoft";
  }
  return fallback;
}

/**
 * Resolves a student's school name/query into canonical school metadata, website,
 * and platform login URL so automation knows where homework lives before launching a browser.
 */
export class SchoolDiscoveryService {
  private readonly cache = new Map<string, { matches: SchoolMatch[]; expiresAt: number }>();
  private readonly fetchImpl: typeof fetch;
  private readonly webSearch?: (query: string) => Promise<string[]>;
  private readonly timeoutMs: number;

  constructor(options: SchoolSearchOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.webSearch = options.webSearch;
    this.timeoutMs = options.timeoutMs ?? 2500;
  }

  async searchSchools(query: string, platform: PlatformId = "maths"): Promise<SchoolMatch[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const cacheKey = `${platform}:${trimmed.toLowerCase()}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.matches.map((m) => ({ ...m, source: "cache" }));
    }

    const matches: SchoolMatch[] = [];

    // 1) Try Sparx school directory endpoint when applicable
    const endpoint = SPARX_AUTH_ENDPOINTS[platform];
    if (endpoint) {
      try {
        const url = `${endpoint}?q=${encodeURIComponent(trimmed)}`;
        const res = await this.fetchImpl(url, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs)
        });
        if (res.ok) {
          const data = (await res.json()) as
            | Array<{ name?: string; town?: string; postcode?: string; url?: string; website?: string }>
            | { schools?: Array<{ name?: string; town?: string; postcode?: string; url?: string; website?: string }> };
          const list = Array.isArray(data) ? data : data.schools ?? [];
          for (const item of list.slice(0, 8)) {
            if (!item.name) continue;
            matches.push({
              name: item.name,
              town: item.town,
              postcode: item.postcode,
              website: item.website ?? item.url,
              platformLoginUrl: item.url,
              source: "sparx_directory"
            });
          }
        }
      } catch {
        // Directory endpoint unreachable or rate-limited; fall through to webSearch/user_input
      }
    }

    // 2) Try webSearch / school website discovery if available and no directory hit yet
    if (matches.length === 0 && this.webSearch) {
      try {
        const snippets = await this.webSearch(`${trimmed} school website ${platform} login`);
        for (const snippet of snippets.slice(0, 5)) {
          const urlMatch = snippet.match(/https?:\/\/[^\s"'<>)]+/i);
          if (urlMatch) {
            matches.push({
              name: trimmed,
              website: urlMatch[0],
              platformLoginUrl: this.inferPlatformUrlFromWebsite(urlMatch[0], platform),
              source: "web_search"
            });
          }
        }
      } catch {
        // Fall through
      }
    }

    // 3) Always include normalized fallback so login flow never dead-ends
    if (matches.length === 0) {
      matches.push({
        name: trimmed,
        source: "user_input"
      });
    }

    this.cache.set(cacheKey, { matches, expiresAt: Date.now() + 6 * 3600_000 });
    return matches;
  }

  async resolveBestMatch(query: string, platform: PlatformId = "maths"): Promise<SchoolMatch | null> {
    const results = await this.searchSchools(query, platform);
    return results[0] ?? null;
  }

  private inferPlatformUrlFromWebsite(website: string, platform: PlatformId): string | undefined {
    const lower = website.toLowerCase();
    if (platform === "maths" && lower.includes("sparx")) return website;
    if (platform === "seneca" && lower.includes("seneca")) return website;
    return undefined;
  }
}
