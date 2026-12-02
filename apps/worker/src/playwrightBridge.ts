import fs from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { LoginType, PlatformId } from "@openstudy/core";
import type { BrowserPagePort, UrlHomeworkQuestion } from "./index.js";
import { PLATFORM_BRIDGE_CONFIGS, type PlatformBridgeConfig } from "./platformRegistry.js";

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

/**
 * Real Playwright browser bridge supporting:
 * 1) Encrypted student credentials (School + Email/Gmail + Password + Normal/Google/Microsoft form)
 * 2) Bookmarklet cookie injection
 * 3) Live DOM question extraction & answer submission on any homework URL
 */
export class PlaywrightPlatformBridge implements BrowserPagePort {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private activeConfig: PlatformBridgeConfig = PLATFORM_BRIDGE_CONFIGS.maths;

  async launch(headless = true): Promise<void> {
    const executablePath = resolveBrowserExecutable();
    this.browser = await chromium.launch({
      headless,
      ...(executablePath ? { executablePath } : { channel: "msedge" })
    });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    await this.browser?.close().catch(() => undefined);
    this.page = null;
    this.context = null;
    this.browser = null;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("PlaywrightPlatformBridge is not launched.");
    return this.page;
  }

  async navigate(url: string): Promise<void> {
    const page = this.requirePage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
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

    const targetUrl = creds.loginUrlOverride ?? cfg.loginUrl;
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });

    if (cfg.requiresSchool && creds.schoolName && cfg.schoolInputSelector) {
      const schoolInput = page.locator(cfg.schoolInputSelector).first();
      if ((await schoolInput.count()) > 0) {
        await schoolInput.fill(creds.schoolName);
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

    if (creds.loginType === "google") {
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
    } else if (creds.loginType === "microsoft") {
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
        reason: "2FA or human verification required on login. Please approve or use Bookmarklet Login."
      };
    }

    return { ok: true };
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

    return page.evaluate((sel) => {
      const nodes = Array.from(document.querySelectorAll(sel));
      return nodes
        .map((el, idx) => {
          const id = el.getAttribute("data-question-id") || el.id || `q-${idx + 1}`;
          const promptEl = el.querySelector("[data-prompt], .prompt, p, label, h2, h3");
          const prompt = (promptEl?.textContent || el.textContent || "").trim();
          const optionNodes = Array.from(
            el.querySelectorAll('input[type="radio"] + label, [role="radio"], .option')
          );
          const options = optionNodes
            .map((o) => (o.textContent || "").trim())
            .filter((t) => t.length > 0);
          return { id, prompt, ...(options.length > 0 ? { options } : {}) };
        })
        .filter((q) => q.prompt.length > 0);
    }, selector);
  }

  async submitAnswer(
    questionId: string,
    answer: string,
    options?: { humanTyping?: boolean; sleep?: (ms: number) => Promise<void> }
  ): Promise<void> {
    const page = this.requirePage();
    const container = page.locator(`[data-question-id="${questionId}"], #${questionId}`).first();
    const scope = (await container.count()) > 0 ? container : page.locator("body");

    const input = scope.locator(this.activeConfig.answerInputSelector).first();
    if ((await input.count()) > 0) {
      if (options?.humanTyping) {
        await typeLikeHuman(input, answer, options.sleep);
      } else {
        await input.fill(answer);
      }
    }

    if (this.activeConfig.submitAnswerSelector) {
      const btn = scope.locator(this.activeConfig.submitAnswerSelector).first();
      if ((await btn.count()) > 0) {
        await btn.click();
        await page.waitForLoadState("domcontentloaded").catch(() => undefined);
      }
    }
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
