# OpenStudy — Open-Source Homework, Revision & Exam Paper Platform

Welcome! **OpenStudy** is a free, open-source toolkit you can self-host for students and study communities. It includes a **Discord bot**, a **clean web dashboard**, a **multi-provider AI Token Fleet** (NVIDIA, Gemini, Groq, OpenAI), and **browser automation** for 13+ learning platforms.

---

## What It Does (In Plain English)
- **Homework Queue (`Instant` or `Custom Time` up to 2h 30m):** Logs into supported platforms (using encrypted credentials or a 5-minute Bookmarklet), types answers slowly like a real person with random thinking pauses, and sends live progress updates to Discord DMs.
- **Humanized Writing & AI-Trap Shield:** Ignores hidden traps left for AI on question papers, avoids hyphens, emojis, hard English words, and AI buzzwords, and writes the exact number of paragraphs asked.
- **Easy Revision Notes (`/revise`):** Scans past homework (or takes a topic, chapter, or link) and explains it like you're 5 years old with real-life examples.
- **Question & Sample Papers (`/questionpaper`, `/samplepaper`):** Builds practice papers for your school & grade (searching nearby schools if needed) and full exam-mode sample papers with mark schemes.
- **Mass API Key Fleet:** Load lots of NVIDIA, Gemini, Groq, and OpenAI keys. If one key hits a rate limit, it stays paused until it resets while the next key in the pool takes over automatically.
- **Flexible Paywall or Free Mode:** Offer everything free (`PREMIUM_MODE=free`), or use Stripe, custom payment links, Crypto, UPI, 14-day anti-alt Free Trials, or Discord ticket verification.

---

## Option 1: Change Anything Using an AI Agent (Super Easy!)

Because the code is split into small, clean files, you can open this folder in **any AI coding tool** (Cursor, Antigravity, GitHub Copilot, Claude Code, Windsurf) and just tell the AI what you want to change!

### Quick File Map for Your AI Agent
| What you want to change | Tell your AI agent to edit this file |
| --- | --- |
| **Discord Ticket panel, rules, or buttons** | `apps/discord-bot/src/ticketPanel.ts` |
| **Discord Queue / FAQ / Premium / Revision embeds** | `apps/discord-bot/src/panels.ts` |
| **Discord `!` prefix & `/` slash commands** | `apps/discord-bot/src/commands.ts` & `apps/discord-bot/src/index.ts` |
| **AI writing style, banned words, or paragraph rules** | `packages/solver/src/humanizer.ts` |
| **AI-trap question paper shield** | `packages/solver/src/injectionShield.ts` |
| **Revision notes & Question/Sample paper prompts** | `packages/tutor/src/revisionTeacher.ts` & `paperGenerator.ts` |
| **AI model rankings & key rotation** | `packages/token-fleet/src/modelRanking.ts` & `keyPool.ts` |
| **Supported homework platforms & selectors** | `apps/worker/src/platformRegistry.ts` |
| **Slow human typing & thinking pauses** | `apps/worker/src/playwrightBridge.ts` |
| **Website colors, layout, and forms** | `apps/web/public/index.html`, `styles.css`, `app.js` |
| **Paywall, Stripe / Crypto / UPI / Free mode** | `apps/api/src/billing.ts` |
| **Database (Supabase / MongoDB / Memory)** | `packages/db/src/index.ts` |

### Example Prompts You Can Give an AI Agent
- *"Edit `apps/discord-bot/src/ticketPanel.ts` to add a new 'Account Help' button."*
- *"Edit `apps/web/public/styles.css` to make the website theme light blue."*
- *"Edit `apps/worker/src/platformRegistry.ts` to add a new study website."*

---

## Option 2: Set It Up Yourself (Step by Step)

1. **Install Node.js** (v22 or newer).
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Create your `.env` file:**
   Copy `.env.example` to `.env` and fill in your own tokens (Discord bot token, encryption key, optional Google/Microsoft OAuth, Supabase/MongoDB, and Stripe/Crypto/UPI settings). **Never share or commit your `.env` file.**
4. **Run the tests to verify everything works:**
   ```bash
   npm run typecheck
   npm test
   ```
5. **Start the services:**
   - API + Web UI: `npm --workspace=@openstudy/api start`
   - Discord Bot (wired to worker + Token Fleet): `npm --workspace=@openstudy/discord-bot start`
   - Standalone URL Worker CLI: `npm --workspace=@openstudy/worker start -- https://example.com/homework`

> **Note on Platform Selectors, Credentials & Bookmarklets:**  
> Live third-party school portals require your own student credentials and may update their HTML or use anti-bot protection. The selectors in `apps/worker/src/platformRegistry.ts` are starter templates verified against local HTML fixtures in tests; use `packages/rea-bridge` (`npx rea-agents`) or Chrome DevTools to inspect and update selectors for any live site you maintain.  
> **Bookmarklet Login Limitation:** Browser bookmarklets run inside page JS and cannot read `HttpOnly` session cookies (`document.cookie` only sees non-HttpOnly cookies + `localStorage`). Use **Encrypted Credentials Login** for sites that rely on `HttpOnly` session cookies.
