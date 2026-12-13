import fs from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { DiscoveredHomeworkItem, LoginType, PlatformId } from "@openstudy/core";
import type { BrowserPagePort, SubmissionVerificationResult, UrlHomeworkQuestion } from "./index.js";
import { PLATFORM_BRIDGE_CONFIGS, type PlatformBridgeConfig } from "./platformRegistry.js";
import { inferLoginTypeFromEmail, SchoolDiscoveryService } from "./schoolDiscovery.js";

export interface StudentLoginCredentials {
  platform: PlatformId;
  schoolName?: string;
  emailOrUsername: string;
  password: string;
  loginType: LoginType;
  loginUrlOverride?: string;
}

export interface LoginAttemptResult {
  ok: boolean;
  needsHumanAction?: boolean;
  reason?: string;
  usedCachedSession?: boolean;
  resolvedSchoolName?: string;
  resolvedLoginUrl?: string;
}

export interface BridgeLaunchOptions {
  headless?: boolean;
  storageStateJson?: string;
  fastMode?: boolean;
  useWarmPool?: boolean;
}

export function resolveBrowserExecutable(): string | undefined {
  const candidates = [
    process.env.BROWSER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

const warmBrowsers = new Map<string, Promise<Browser>>();

async function acquireWarmBrowser(headless: boolean): Promise<Browser> {
  const key = headless ? "headless" : "headed";
  const existing = warmBrowsers.get(key);
  if (existing) {
    const b = await existing.catch(() => null);
    if (b && b.isConnected()) return b;
    warmBrowsers.delete(key);
  }
  const executablePath = resolveBrowserExecutable();
  const launched = chromium.launch({
    headless,
    ...(executablePath ? { executablePath } : { channel: "msedge" })
  });
  warmBrowsers.set(key, launched);
  return launched;
}

export async function closeWarmBrowserPool(): Promise<void> {
  const entries = Array.from(warmBrowsers.values());
  warmBrowsers.clear();
  await Promise.all(entries.map(async (p) => (await p.catch(() => null))?.close().catch(() => undefined)));
}

/**
 * Real Playwright browser bridge supporting:
 * 1) Encrypted storageState session caching & warm browser pooling for sub-second repeat logins
 * 2) School discovery + autocomplete selection & Normal/Google/Microsoft SSO flows
 * 3) Bookmarklet cookie injection
 * 4) Live DOM question extraction, Sparx bookwork capture & closed-loop answer verification
 */
export class PlaywrightPlatformBridge implements BrowserPagePort {
  private browser: Browser | null = null;
  private ownsBrowser = false;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private activeConfig: PlatformBridgeConfig = PLATFORM_BRIDGE_CONFIGS.maths;
  private readonly schoolDiscovery: SchoolDiscoveryService;
  readonly bookworkHistory = new Map<string, string>();

  constructor(schoolDiscovery?: SchoolDiscoveryService) {
    this.schoolDiscovery = schoolDiscovery ?? new SchoolDiscoveryService();
  }

  async launch(headlessOrOptions: boolean | BridgeLaunchOptions = true): Promise<void> {
    const opts: BridgeLaunchOptions =
      typeof headlessOrOptions === "boolean"
        ? { headless: headlessOrOptions }
        : headlessOrOptions;
    const headless = opts.headless ?? true;
    const useWarmPool = opts.useWarmPool ?? true;
    const fastMode = opts.fastMode ?? true;

    if (useWarmPool) {
      this.browser = await acquireWarmBrowser(headless);
      this.ownsBrowser = false;
    } else {
      const executablePath = resolveBrowserExecutable();
      this.browser = await chromium.launch({
        headless,
        ...(executablePath ? { executablePath } : { channel: "msedge" })
      });
      this.ownsBrowser = true;
    }

    const parsedState = opts.storageStateJson
      ? (JSON.parse(opts.storageStateJson) as Parameters<Browser["newContext"]>[0] extends infer O
          ? O extends { storageState?: infer S }
            ? S
            : never
          : never)
      : undefined;

    this.context = await this.browser.newContext(parsedState ? { storageState: parsedState } : {});
    if (fastMode) {
      await this.context.route("**/*", (route) => {
        const type = route.request().resourceType();
        if (type === "image" || type === "media" || type === "font") {
          return route.abort();
        }
        return route.continue();
      });
    }
    this.page = await this.context.newPage();
  }

  async exportStorageState(): Promise<string | null> {
    if (!this.context) return null;
    const state = await this.context.storageState();
    return JSON.stringify(state);
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    if (this.ownsBrowser) {
      await this.browser?.close().catch(() => undefined);
    }
    this.page = null;
    this.context = null;
    this.browser = null;
    this.ownsBrowser = false;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("PlaywrightPlatformBridge is not launched.");
    return this.page;
  }

  async navigate(url: string): Promise<void> {
    const page = this.requirePage();
    let lastError: unknown = null;
    for (const waitUntil of ["domcontentloaded", "load"] as const) {
      try {
        await page.goto(url, { waitUntil, timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1500));
        return;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error(`Navigation to ${url} failed`);
  }

  /**
   * Simulates natural student reading/focus activity (mouse movement, scroll, focus)
   * without tampering with native Date.now() vs new Date() invariants.
   */
  async advanceSimulatedTime(ms: number): Promise<void> {
    if (!this.page || ms <= 0) return;
    await this.page.mouse.move(120 + Math.random() * 240, 140 + Math.random() * 180).catch(() => undefined);
    await this.page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 160, clientY: 180 }));
    }).catch(() => undefined);
  }

  /**
   * Checks whether the current page/session is already authenticated on the platform.
   */
  async isLoggedIn(platform: PlatformId): Promise<boolean> {
    const page = this.requirePage();
    const cfg = PLATFORM_BRIDGE_CONFIGS[platform];
    this.activeConfig = cfg;
    if (cfg.loggedInSelector) {
      const marker = page.locator(cfg.loggedInSelector).first();
      if ((await marker.count()) > 0 && (await marker.isVisible().catch(() => false))) {
        return true;
      }
    }
    const hasPassField = (await page.locator(cfg.normalPassSelector).count().catch(() => 0)) > 0;
    const url = page.url().toLowerCase();
    return !hasPassField && !url.includes("login") && !url.includes("signin");
  }

  /**
   * Finds the first incomplete homework task URL from the student's dashboard/homework list.
   * Drills down up to 3 hops (e.g. Sparx dashboard -> package -> incomplete task/question).
   */
  async discoverActiveHomeworkUrl(platform: PlatformId): Promise<string | null> {
    const page = this.requirePage();
    const cfg = PLATFORM_BRIDGE_CONFIGS[platform];
    this.activeConfig = cfg;
    if (cfg.homeworkListUrl && !page.url().startsWith(cfg.homeworkListUrl)) {
      await page.goto(cfg.homeworkListUrl, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
      await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
    }
    if (!cfg.homeworkTaskLinkSelector) return page.url();

    for (let hop = 0; hop < 3; hop++) {
      // Stop if interactive question controls are already present on this view
      const interactiveCount = await page
        .locator(`${cfg.answerInputSelector}, ${cfg.optionButtonSelector ?? '[role="radio"]'}`)
        .count()
        .catch(() => 0);
      if (interactiveCount > 0 && hop > 0) return page.url();

      await page.locator(cfg.homeworkTaskLinkSelector).first().waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
      const taskLink = page.locator(cfg.homeworkTaskLinkSelector).first();
      if ((await taskLink.count()) === 0) {
        return hop === 0 ? null : page.url();
      }
      const href = await taskLink.getAttribute("href").catch(() => null);
      if (href) {
        const nextUrl = new URL(href, page.url()).toString();
        await page.goto(nextUrl, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
      } else {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => undefined),
          taskLink.click()
        ]);
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
      }
    }
    return page.url();
  }

  /**
   * Scrapes the student's "My Homework" / assignments list from the platform portal
   * so pending, late, and in-progress items can be shown in the web dashboard & Discord.
   */
  async discoverHomeworkList(platform: PlatformId, listUrlOverride?: string): Promise<DiscoveredHomeworkItem[]> {
    const page = this.requirePage();
    const cfg = PLATFORM_BRIDGE_CONFIGS[platform];
    this.activeConfig = cfg;

    const targetListUrl = listUrlOverride ?? cfg.homeworkListUrl;
    if (targetListUrl && !page.url().startsWith(targetListUrl)) {
      await page.goto(targetListUrl, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
    }

    const baseUrl = page.url();
    const selector =
      cfg.homeworkTaskLinkSelector ??
      'a[href*="/package/"], a[href*="/assignment/"], [data-testid="homework-item"], .homework-package, .task-item';

    const loc = page.locator(selector);
    const count = Math.min(await loc.count().catch(() => 0), 30);
    const rawEntries: Array<{ idAttr: string | null; rawHref: string; rawText: string; titleText: string }> = [];

    for (let i = 0; i < count; i++) {
      const entry = await loc
        .nth(i)
        .evaluate((el) => {
          const anchor = el.tagName === "A" ? (el as HTMLAnchorElement) : el.querySelector("a[href]");
          const titleEl = el.querySelector("[data-title], .homework-title, h2, h3, strong");
          return {
            idAttr: el.getAttribute("data-homework-id") || el.id || null,
            rawHref: anchor?.getAttribute("href") || el.getAttribute("data-href") || "",
            rawText: (el.textContent || "").replace(/\s+/g, " ").trim(),
            titleText: (titleEl?.textContent || "").replace(/\s+/g, " ").trim()
          };
        })
        .catch(() => null);
      if (entry) rawEntries.push(entry);
    }

    const seen = new Set<string>();
    const items: DiscoveredHomeworkItem[] = [];

    for (let idx = 0; idx < rawEntries.length; idx++) {
      const { idAttr, rawHref, rawText, titleText } = rawEntries[idx]!;
      if (!rawText) continue;

      let url = baseUrl;
      if (rawHref) {
        try {
          url = new URL(rawHref, baseUrl).toString();
        } catch {
          url = baseUrl;
        }
      }
      if (seen.has(`${url}::${rawText}`)) continue;
      seen.add(`${url}::${rawText}`);

      const dueMatch = rawText.match(/Due\s+(?:in\s+[^A-Z]+|[\w\s]+?ago)/i);
      const dueLabel = dueMatch ? dueMatch[0].trim() : undefined;

      const pctMatch = rawText.match(/(\d{1,3}%|\bNot started\b)/i);
      const progressText = pctMatch ? pctMatch[1] : undefined;

      const lower = rawText.toLowerCase();
      let statusBadge: DiscoveredHomeworkItem["statusBadge"] = "due";
      if (/\bcompleted\b|100%/.test(lower)) statusBadge = "completed";
      else if (/\blate\b/.test(lower)) statusBadge = "late";
      else if (/\bnew\b/.test(lower)) statusBadge = "new";
      else if (pctMatch && /\d+%/.test(pctMatch[1] ?? "")) statusBadge = "in_progress";

      const title =
        titleText ||
        rawText
          .replace(/Due\s+(?:in\s+[^A-Z]+|[\w\s]+?ago)/i, "")
          .replace(/\b(\d{1,3}%|Not started|New|Late|Completed)\b/gi, "")
          .replace(/\s+/g, " ")
          .trim();

      items.push({
        id: idAttr || `hw-${idx + 1}`,
        platform,
        title: title || `Homework ${idx + 1}`,
        ...(dueLabel ? { dueLabel } : {}),
        ...(progressText ? { progressText } : {}),
        statusBadge,
        url
      });
    }

    return items;
  }

  /**
   * Restores a bookmarklet-captured origin, cookies, and session storage into the Playwright page.
   */
  async restoreBookmarkletSession(payloadJson: string): Promise<void> {
    const page = this.requirePage();
    const parsed = JSON.parse(payloadJson) as {
      origin?: string;
      cookie?: string;
      storage?: Record<string, string>;
    };
    if (!parsed.origin) return;
    if (parsed.cookie) {
      const originUrl = new URL(parsed.origin);
      const cookies = parsed.cookie
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((pair) => {
          const idx = pair.indexOf("=");
          return idx > 0
            ? {
                name: pair.slice(0, idx).trim(),
                value: pair.slice(idx + 1).trim(),
                url: originUrl.origin
              }
            : null;
        })
        .filter((c): c is { name: string; value: string; url: string } => Boolean(c));
      if (cookies.length > 0) {
        await page.context().addCookies(cookies);
      }
    }
    await page.goto(parsed.origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (parsed.storage && Object.keys(parsed.storage).length > 0) {
      await page.evaluate((entries) => {
        for (const [k, v] of Object.entries(entries)) {
          localStorage.setItem(k, v);
        }
      }, parsed.storage);
    }
  }

  async loginWithCredentials(creds: StudentLoginCredentials): Promise<LoginAttemptResult> {
    const page = this.requirePage();
    const cfg = PLATFORM_BRIDGE_CONFIGS[creds.platform];
    this.activeConfig = cfg;

    let resolvedSchoolName = creds.schoolName;
    let resolvedLoginUrl = creds.loginUrlOverride ?? cfg.loginUrl;

    if (cfg.requiresSchool && creds.schoolName && !creds.loginUrlOverride) {
      const match = await this.schoolDiscovery.resolveBestMatch(creds.schoolName, creds.platform);
      if (match) {
        resolvedSchoolName = match.name;
        if (match.platformLoginUrl) resolvedLoginUrl = match.platformLoginUrl;
      }
    }

    let loginGotoError: unknown = null;
    for (const waitUntil of ["domcontentloaded", "load"] as const) {
      try {
        await page.goto(resolvedLoginUrl, { waitUntil, timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1500));
        loginGotoError = null;
        break;
      } catch (err) {
        loginGotoError = err;
      }
    }
    if (loginGotoError) throw loginGotoError;

    // Fast path: if restored storageState is already authenticated, skip login form completely
    if (await this.isLoggedIn(creds.platform)) {
      return {
        ok: true,
        usedCachedSession: true,
        resolvedSchoolName,
        resolvedLoginUrl
      };
    }

    if (cfg.requiresSchool && resolvedSchoolName && cfg.schoolInputSelector) {
      const schoolInput = page.locator(cfg.schoolInputSelector).first();
      if ((await schoolInput.count()) > 0) {
        await schoolInput.fill(resolvedSchoolName);
        if (cfg.schoolDropdownOptionSelector) {
          const option = page.locator(cfg.schoolDropdownOptionSelector).first();
          await option.waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
          if ((await option.count()) > 0 && (await option.isVisible().catch(() => false))) {
            await option.click().catch(() => undefined);
          }
        }
        if (cfg.schoolConfirmSelector) {
          const confirmBtn = page.locator(cfg.schoolConfirmSelector).first();
          if ((await confirmBtn.count()) > 0) {
            await Promise.all([
              page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 3_000 }).catch(() => undefined),
              confirmBtn.click()
            ]);
          }
        }
      }
    }

    const effectiveLoginType =
      creds.loginType === "normal"
        ? inferLoginTypeFromEmail(creds.emailOrUsername, "normal")
        : creds.loginType;

    if (effectiveLoginType === "google") {
      const gBtn = page.locator(cfg.googleButtonSelector).first();
      if ((await gBtn.count()) > 0) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 3_000 }).catch(() => undefined),
          gBtn.click()
        ]);
      }
      await this.fillTwoStepEmailPassword(
        ['input[type="email"]'],
        ['#identifierNext', 'button:has-text("Next")'],
        ['input[type="password"]'],
        ['#passwordNext', 'button:has-text("Next")', 'button[type="submit"]'],
        creds.emailOrUsername,
        creds.password
      );
    } else if (effectiveLoginType === "microsoft") {
      const mBtn = page.locator(cfg.microsoftButtonSelector).first();
      if ((await mBtn.count()) > 0) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 3_000 }).catch(() => undefined),
          mBtn.click()
        ]);
      }
      await this.fillTwoStepEmailPassword(
        ['input[name="loginfmt"]', 'input[type="email"]'],
        ['input[type="submit"]', 'button[type="submit"]', 'button:has-text("Next")'],
        ['input[name="passwd"]', 'input[type="password"]'],
        ['input[type="submit"]', 'button[type="submit"]', 'button:has-text("Sign in")'],
        creds.emailOrUsername,
        creds.password
      );
    } else {
      await page.locator(cfg.normalUserSelector).first().fill(creds.emailOrUsername);
      await page.locator(cfg.normalPassSelector).first().fill(creds.password);
      await page.locator(cfg.normalSubmitSelector).first().click();
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    }

    // Check for 2FA / CAPTCHA without ever trying to bypass them
    const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
    if (
      bodyText.includes("2-step verification") ||
      bodyText.includes("approve sign in") ||
      bodyText.includes("enter the code") ||
      bodyText.includes("verify you are human")
    ) {
      return {
        ok: false,
        needsHumanAction: true,
        reason: "2FA or human verification required on login. Please approve or use Bookmarklet Login.",
        resolvedSchoolName,
        resolvedLoginUrl
      };
    }

    return {
      ok: true,
      usedCachedSession: false,
      resolvedSchoolName,
      resolvedLoginUrl
    };
  }

  private async findFirstVisible(selectors: string[]) {
    const page = this.requirePage();
    for (const sel of selectors) {
      const loc = page.locator(sel).first();
      if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
        return loc;
      }
    }
    return page.locator(selectors[0]!).first();
  }

  private async fillTwoStepEmailPassword(
    emailSelectors: string[],
    nextSelectors: string[],
    passSelectors: string[],
    submitSelectors: string[],
    email: string,
    password: string
  ): Promise<void> {
    const page = this.requirePage();
    const emailInput = await this.findFirstVisible(emailSelectors);
    await emailInput.fill(email);

    const nextBtn = await this.findFirstVisible(nextSelectors);
    if ((await nextBtn.count()) > 0) {
      await nextBtn.click();
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    }

    const passInput = page.locator(passSelectors.join(", ")).first();
    await passInput.waitFor({ state: "visible", timeout: 10_000 });
    await passInput.fill(password);

    const submitBtn = await this.findFirstVisible(submitSelectors);
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => undefined),
      submitBtn.click()
    ]);
  }

  async extractQuestions(): Promise<UrlHomeworkQuestion[]> {
    const page = this.requirePage();
    const selector = this.activeConfig.questionContainerSelector;
    const bookworkSelector = this.activeConfig.bookworkCodeSelector;
    const inputSel = this.activeConfig.answerInputSelector;
    const optionSel = this.activeConfig.optionButtonSelector ?? '[role="radio"], .option-button';
    const fallbackSelector =
      'form, section, main, [class*="question" i], [class*="task" i], [class*="exercise" i], .question, .task, .exercise';

    // Sparx and other SPAs hydrate question content asynchronously after navigation.
    // Retry waiting for question containers so we don't extract before the DOM is ready.
    for (let attempt = 0; attempt < 6; attempt++) {
      const count = await page.locator(selector).count().catch(() => 0);
      if (count > 0) break;
      await new Promise((r) => setTimeout(r, 2000));
    }

    const extracted = await page.evaluate(
      ({ sel, bwSel, iSel, oSel, fallback }) => {
        const bwCode = bwSel ? document.querySelector(bwSel)?.textContent?.trim() : undefined;
        const primaryNodes = Array.from(document.querySelectorAll(sel));
        const fallbackNodes = Array.from(document.querySelectorAll(fallback)).filter(
          (el) => !primaryNodes.includes(el) && Boolean(el.querySelector(iSel) || el.querySelector(oSel))
        );
        const allNodes = [...primaryNodes, ...fallbackNodes];
        return allNodes
          .map((el, idx) => {
            const hasExplicitQuestionAttr =
              el.hasAttribute("data-question") ||
              el.hasAttribute("data-question-id") ||
              el.getAttribute("data-testid") === "question-container";
            const hasInteractive = Boolean(el.querySelector(iSel) || el.querySelector(oSel));
            if (!hasExplicitQuestionAttr && !hasInteractive) return null;

            const id = el.getAttribute("data-question-id") || el.id || `q-${idx + 1}`;
            const promptEl = el.querySelector("[data-prompt], .prompt, p, label, h2, h3");
            const prompt = (promptEl?.textContent || el.textContent || "").trim();
            const optionNodes = Array.from(
              el.querySelectorAll('input[type="radio"] + label, [role="radio"], .option, [data-testid="choice-button"], button[data-option]')
            );
            const options = optionNodes
              .map((o) => (o.textContent || "").trim())
              .filter((t) => t.length > 0);
            return {
              id,
              prompt,
              ...(options.length > 0 ? { options } : {}),
              ...(bwCode ? { bookworkCode: bwCode } : {})
            };
          })
          .filter((q): q is NonNullable<typeof q> => Boolean(q && q.prompt.length > 0));
      },
      { sel: selector, bwSel: bookworkSelector, iSel: inputSel, oSel: optionSel, fallback: fallbackSelector }
    );

    for (const q of extracted) {
      if (q.bookworkCode) {
        this.bookworkHistory.set(q.bookworkCode, q.id);
      }
    }
    return extracted;
  }

  async advanceToNextQuestion(): Promise<UrlHomeworkQuestion[]> {
    const page = this.requirePage();
    const nextBtn = page
      .locator(
        'button[data-testid="next-question"], button:has-text("Next question"):not(:disabled), button:has-text("Next task"):not(:disabled), button:has-text("Next"):not(:disabled), button:has-text("Continue"):not(:disabled)'
      )
      .first();
    if ((await nextBtn.count().catch(() => 0)) === 0 || !(await nextBtn.isVisible().catch(() => false))) {
      return [];
    }
    await Promise.all([
      page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined),
      nextBtn.click().catch(() => undefined)
    ]);
    return this.extractQuestions();
  }

  async submitAnswer(
    questionId: string,
    answer: string,
    options?: { humanTyping?: boolean; sleep?: (ms: number) => Promise<void> }
  ): Promise<SubmissionVerificationResult> {
    const page = this.requirePage();
    const container = page.locator(`[data-question-id="${questionId}"], #${questionId}`).first();
    const hasContainer = (await container.count()) > 0;
    const scope = hasContainer ? container : page.locator("body");

    let interacted = false;
    // Try MCQ option button match first when platform exposes clickable choices
    if (this.activeConfig.optionButtonSelector) {
      const choiceBtns = scope.locator(this.activeConfig.optionButtonSelector);
      const count = await choiceBtns.count().catch(() => 0);
      const normalizedAnswer = answer.trim().toLowerCase();
      for (let i = 0; i < count; i++) {
        const btn = choiceBtns.nth(i);
        const text = (await btn.innerText().catch(() => "")).trim().toLowerCase();
        if (text && (text === normalizedAnswer || text.includes(normalizedAnswer))) {
          await btn.click();
          interacted = true;
          break;
        }
      }
    }

    if (!interacted) {
      const input = scope.locator(this.activeConfig.answerInputSelector).first();
      if ((await input.count()) > 0) {
        const useHumanTyping = options?.humanTyping ?? true;
        if (useHumanTyping) {
          await typeLikeHuman(input, answer, options?.sleep);
        } else {
          await input.fill(answer);
        }
        interacted = true;
      }
    }

    if (this.activeConfig.submitAnswerSelector) {
      const btn = scope.locator(this.activeConfig.submitAnswerSelector).first();
      if ((await btn.count()) > 0) {
        await btn.click();
        await page.waitForLoadState("domcontentloaded").catch(() => undefined);
      }
    }

    // Closed-loop verification bound to questionId / native feedback
    let verifiedCorrect: boolean | undefined;
    let feedbackText: string | undefined;

    if (this.activeConfig.feedbackCorrectSelector) {
      const okLoc = scope.locator(this.activeConfig.feedbackCorrectSelector).first();
      if ((await okLoc.count().catch(() => 0)) > 0 && (await okLoc.isVisible().catch(() => false))) {
        verifiedCorrect = true;
        feedbackText = (await okLoc.innerText().catch(() => "")).trim();
      }
    }
    if (verifiedCorrect === undefined && this.activeConfig.feedbackIncorrectSelector) {
      const badLoc = scope.locator(this.activeConfig.feedbackIncorrectSelector).first();
      if ((await badLoc.count().catch(() => 0)) > 0 && (await badLoc.isVisible().catch(() => false))) {
        verifiedCorrect = false;
        feedbackText = (await badLoc.innerText().catch(() => "")).trim();
      }
    }

    if (verifiedCorrect === undefined && hasContainer) {
      const stillVisible = await container.isVisible().catch(() => false);
      if (!stillVisible) {
        verifiedCorrect = true;
        feedbackText = "Question advanced after submission";
      }
    }

    return {
      questionId,
      submitted: interacted,
      verifiedCorrect,
      feedbackText
    };
  }
}

export interface TypableLocator {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  pressSequentially(text: string, options?: { delay?: number }): Promise<void>;
}

/**
 * Types slowly like a real student: clears the field, types word by word with
 * per-keystroke jitter, and inserts random thinking pauses at punctuation or
 * random intervals.
 */
export async function typeLikeHuman(
  locator: TypableLocator,
  text: string,
  sleepImpl: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  rand: () => number = Math.random
): Promise<void> {
  await locator.click();
  await locator.fill("");

  const chunks = text.split(/(\s+)/);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (!chunk) continue;

    const keyDelay = Math.round(45 + rand() * 95); // 45-140ms per character
    await locator.pressSequentially(chunk, { delay: keyDelay });

    // Random thinking pause after sentences or ~25% of words (700ms - 2400ms)
    const endsSentence = /[.!?]$/.test(chunk.trim());
    if (endsSentence || (chunk.trim().length > 0 && rand() < 0.25)) {
      const thinkMs = Math.round(700 + rand() * 1700);
      await sleepImpl(thinkMs);
    }
  }
}
