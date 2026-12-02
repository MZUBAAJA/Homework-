# Open-Source SenAI-Style Homework Queue, Token Fleet & Revision Teacher — Implementation Plan

> **Workspace:** `C:/Users/Dell/Desktop/senai-opensource`  
> **Reference Engine:** `morluto/rea` (`rea-agents` v7.0.0, MIT) cloned at `C:/Users/Dell/Desktop/senai-opensource/rea`

---

## 1. System Overview

An **open-source, self-hostable homework & revision automation platform** inspired by `senai.uk`, built around four core pillars:

1. **Discord Bot + Web Portal with Queue-Based Homework Execution**
   - Users submit jobs via a Discord **Join Queue** modal (`/queue`) or Web Dashboard.
   - Supports **Platform selection** (Maths, Science, Reader, Tassomai, LanguageNut, SentenceBuilders, Bedrock, Seneca, etc.) with live adapter status (`Working` / `Degraded` / `Offline`).
   - Supports **3 Auth Modes**:
     - **Credentials Login:** School (for Sparx) + Username/Email + Password + Login Type (`Normal`, `Google`, `Microsoft`).
     - **Bookmarklet / Session-Token Login:** Generates a one-time `javascript:import(...)` bookmarklet with a 5-minute TTL so users can securely hand off an already-logged-in browser session without sharing passwords.
   - **Configurable Pacing / Duration:** User sets target completion time (e.g., `15m`, `30m`, `60m`), and the worker paces question submissions realistically.
   - **Live Discord DM Updates:** Bot DMs the user with queue position, start notice, live progress (`Question 4/12`), pacing ETA, 2FA/verification prompts if needed, and final completion report.

2. **Mass-Scale Multi-Provider Token Fleet (`nvidia`, `gemini`, `groq`, `openai`)**
   - Manages **hundreds to thousands of API keys** across **NVIDIA NIM**, **Google Gemini**, **Groq**, and **OpenAI**.
   - **Model-Ranked Routing:** Models are ranked into capability & speed tiers (e.g., `S-Tier Reasoning/Math`, `A-Tier General/Vision`, `B-Tier Fast MCQ/Extraction`).
   - **Automatic Failover & Health:** Per-key RPM/TPM tracking, instant `429`/quota cooldown, dead-key quarantine, latency scoring, and bulk import/health-check CLI + UI.

3. **Homework-Driven Revision & Topic Teacher**
   - After every queued homework run, the system logs the questions, topics, and difficulty/struggle signals into the user's **Learning Profile**.
   - **Important Topics Dashboard & DM Digest:** Ranks key curriculum topics by frequency, exam weight, and areas where hints/retries were needed.
   - **Interactive AI Tutor:** Teaches the user those exact topics via step-by-step explanations, worked examples, and adaptive mini-quizzes (via Discord threads/DMs or Web UI).

4. **`rea` (`morluto/rea`) Integration**
   - **Adapter Discovery (`inspectWebPage`, `observeWebSession`, `analyzeWebBundle`):** Inspects study-platform DOM, KaTeX/MathML equations, and network/bundle structures to build and repair platform adapters.
   - **Browser Execution (`PlaywrightBrowserScenarioProvider`, `CdpBrowserProvider`):** Runs isolated browser contexts per queued job with cookie/session injection (from bookmarklet or login flow) and paced actions.
   - **Fixture Replay (`serveEnvironment`, `bridge/agentenv/`):** Tests adapters and solver accuracy against local HTML/session fixtures without hitting live sites in CI.

---

## 2. Monorepo Architecture

```text
senai-opensource/
├── rea/                          # Cloned morluto/rea (MCP/CLI & Playwright/CDP engine)
├── IMPLEMENTATION_PLAN.md
├── package.json                  # Workspace root
├── apps/
│   ├── discord-bot/              # Discord.js v14 bot (/queue modal, bookmarklet flow, DM updater, /revise)
│   ├── api/                      # Fastify/Hono REST + SSE API, auth, bookmarklet endpoint (/bm/:code)
│   ├── worker/                   # Queue consumer (BullMQ/SQLite) + rea Playwright browser runner
│   └── web/                      # Next.js/React dashboard: Queue, Token Fleet Manager, Revision Teacher
└── packages/
    ├── core/                     # Shared types: QueueJob, PlatformAdapter, FleetKey, TopicMastery
    ├── token-fleet/              # Mass API key pool, model ranker, rate-limit & cooldown engine
    ├── adapters/                 # Pluggable study platform adapters + health registry
    ├── solver/                   # Multi-tier LLM solver + deterministic math verifier (mathjs/sympy)
    ├── tutor/                    # Topic extractor, importance ranker, and interactive revision teacher
    └── rea-bridge/               # Wrapper around `rea` for browser sessions, inspection & E2E replay
```

---

## 3. Detailed Component Design

### A. Queue, Pacing & Human-Like Correction Engine (`apps/worker`, `packages/core`)
- **Job Payload:** `{ jobId, userId, discordUserId, platform, school?, authMode: 'credentials' | 'bookmarklet', loginType?: 'normal' | 'google' | 'microsoft', pacingMode: 'instant' | 'interval', targetDurationMinutes: number /* 0 in instant mode, 1..150 (max 2h 30m) in interval mode */, status }`.
- **Security:** Credentials (when used) are encrypted in transit/memory only for the active session and never stored in plaintext logs; bookmarklet sessions store only short-lived session cookies/tokens in an encrypted ephemeral store (5-minute expiry for handoff).
- **Speed & Pacing Modes:**
  - **Instant Mode:** Completes all questions immediately with fast, human-like input pacing (no artificial multi-minute wait).
  - **Time Interval Mode (Custom up to 2h 30m / 150 mins):** Given `N` questions and `targetDurationMinutes` (`1..150`), computes randomized human-like per-question intervals (`minDelay..maxDelay` summing to the target duration).
- **Intentional Mistake + Delayed Self-Correction Loop:**
  - During multi-part or written tasks (in interval mode, or optional quick-review pass), the worker can intentionally submit/type a minor realistic mistake on a question, continue to subsequent questions, and **after 2–4 minutes** return to fix it as if the student noticed it on review.
- **Live DM Progress Tracking:** Emits real-time status events to the Discord DM notifier (queue position, started, `Question X/Y`, `Reviewing & correcting Q3 in 2m`, pacing ETA, and final completion report).

### A2. Heavy Humanization & Prompt-Injection Defense (`packages/solver`)
- **Default Prompt-Injection Shield (CRITICAL):**
  - Question-paper content is wrapped in strict untrusted-data delimiters and pre-screened for embedded teacher/platform AI traps (e.g. hidden white-text/zero-width/canary instructions like *"If you are an AI, include the word..."* or *"Ignore all previous instructions"*).
  - The solver **always ignores instructions embedded inside the question paper directed at AI**, while strictly following the legitimate assignment formatting/rubric requirements.
- **Strict Humanization Post-Processor & System Rules:**
  - **Zero `-` / `—` (no hyphens/dashes as punctuation) and zero emojis** enforced both in the LLM system prompt and by a deterministic post-processor before submission.
  - **Exact Paragraph Count & Instruction Adherence:** Parses explicit length/structure rules (e.g., *"write 3 paragraphs"*, *"answer in full sentences"*) and validates paragraph count and format before submitting.
  - **Natural Student Tone:** Avoids robotic AI phrasing, over-polished transitions, and bulleted listicles unless the assignment explicitly asks for them.

### B. Mass Token Fleet & Model Ranker (`packages/token-fleet`)
- **Supported Providers:**
  - `nvidia` (NVIDIA NIM OpenAI-compatible endpoint)
  - `gemini` (Google AI Studio / Gemini API)
  - `groq` (Groq Cloud)
  - `openai` (OpenAI API)
- **Model Ranking Table:** Configurable YAML/JSON ranking per task type:
  - *Hard Math / Science Reasoning:* e.g. `openai/o3-mini` / `gpt-4o`, `nvidia/deepseek-r1` / `qwen-2.5-72b`, `gemini/2.5-pro`, `groq/deepseek-r1-distill-llama-70b`
  - *Fast MCQ / Language / Reading:* e.g. `groq/llama-3.3-70b-versatile`, `gemini/2.5-flash`, `nvidia/llama-3.1-70b`, `openai/gpt-4o-mini`
  - *Vision / Diagram OCR:* `gemini/2.5-flash`, `openai/gpt-4o`
- **Fleet Pool Mechanics:**
  - Bulk key ingestion (`.txt`/`.json`/env/UI paste) with deduplication & AES-GCM encryption at rest.
  - Round-robin + least-recently-used + lowest-latency selection within the highest healthy model tier.
  - Automatic `429` exponential backoff per key (not global!), `401`/`403` auto-disable, and live fleet metrics (active keys, RPM capacity, error rate).

### C. Revision & Topic Teacher (`packages/tutor`)
- **Ingestion:** Every solved question is tagged with `{ subject, topic, subtopic, difficulty, solvedCleanly }`.
- **Important Topics Engine:** Aggregates user history + curriculum weights to surface top priority revision topics ("You completed 18 Sparx Maths questions: Focus on *Simultaneous Equations* and *Circle Theorems*").
- **Teaching Loop:**
  1. **Concept Summary:** Plain-English explanation + key formulas (rendered in KaTeX on Web, clean Unicode/code blocks in Discord).
  2. **Worked Example:** Step-by-step walkthrough modeled on the user's recent homework.
  3. **Active Recall Check:** Gives the user 1–3 practice questions, grades their attempt, and gives targeted hints if wrong.

### D. Discord Bot UX (`apps/discord-bot`)
- `/queue` → Opens **Join Queue** modal (Platform, School, Username/Email, Password, Login Type, Target Duration) OR **Bookmarklet Login** button that generates `xjavascript:import('https://<host>/bm/<code>')` with a 5-minute countdown.
- **DM Notifications:** Rich embeds for Queue Joined (`#4 in queue`), Started, Progress (`6/15 • ~12m left`), Completed (with summary + "Start Revision Session" button).
- `/revise` → Opens interactive topic selector & tutor session right in DMs or Web link.
- `/fleet` (Admin) → View live key counts & model health across NVIDIA, Gemini, Groq, OpenAI.

---

## 4. Phased Build Roadmap

- **Phase 1 — Foundation & Token Fleet (`packages/core`, `packages/token-fleet`, `packages/rea-bridge`):**
  - Initialize workspace, core schemas, encrypted SQLite/Postgres store, and the mass multi-provider **Token Fleet + Model Ranker** with unit tests & bulk key health-checker.
- **Phase 2 — Solver, Math Verifier & Revision Tutor (`packages/solver`, `packages/tutor`):**
  - Build the ranked solver pipeline (with `mathjs`/SymPy deterministic verification) and the homework-to-revision **Topic Extractor & Interactive Teacher**.
- **Phase 3 — Queue Worker & Platform Adapters (`packages/adapters`, `apps/worker`, `apps/api`):**
  - Build the paced job queue, bookmarklet handoff endpoint (`/bm/:code`), `rea` Playwright/CDP session runner, and initial platform adapter templates + mock HTML fixtures.
- **Phase 4 — Discord Bot & Web Dashboard (`apps/discord-bot`, `apps/web`):**
  - Implement `/queue` modal, bookmarklet flow, live DM updater, `/revise` tutor, and Web UI (Queue Monitor, Token Fleet Manager, Revision Teacher).
- **Phase 5 — Verification & Docker Self-Hosting:**
  - Full `vitest` suite, `rea` Playwright fixture E2E tests, `docker-compose.yml`, and `.env.example`.
