# OpenStudy (Open-Source Homework Queue, Revision Teacher & Exam Paper Platform)

An open-source, self-hostable homework queue, AI revision teacher, and exam paper generator with a Discord bot, zero-trust web dashboard, and multi-provider Token Fleet (`nvidia`, `gemini`, `groq`, `openai`).

## Features
- **13+ Platform Bridges (`apps/worker`):** Maths, Reader, Science, LanguageNut, Bedrock, Educake, Century, MathsWatch, Carousel, DrFrost, Tassomai, SentenceBuilders, ActiveHub.
- **Mass Token Fleet (`packages/token-fleet`):** Supports bulk API keys across NVIDIA NIM, Google Gemini, Groq, and OpenAI with model ranking and automatic rate-limit preservation until reset.
- **Humanized Solver & AI-Trap Shield (`packages/solver`):** Ignores embedded AI-trap instructions on question papers, bans hyphens/emojis/AI buzzwords/hard English words, and enforces exact paragraph counts.
- **Revision Teacher & Exam Paper Generator (`packages/tutor`):**
  - ELI5 + real-life example revision notes from past homework, topic, chapter, or link.
  - School/nearby-school preparatory question papers by grade, school, and chapter.
  - Full exam-mode sample papers (Sections A/B/C + mark scheme).
- **Discord Bot (`apps/discord-bot`):** `/login`, `/freetrial` (14-day trial with anti-alt IP/VPN check), `/revise`, `/questionpaper`, `/samplepaper`, `!queue`, `!faq`, `!review`, `!premium`, `!ticket` (AI-editable), `!staffrole`, `!adminrole`, `!premiumrole`, `?history @user`.
- **Zero-Trust Web UI & API (`apps/api`, `apps/web`):** Signed `HttpOnly` sessions, CSRF tokens, CSP/XSS headers, SSRF URL validation, salted `scrypt` + AES-256-GCM credential vault, and Supabase/MongoDB support (`packages/db`).

## Setup
1. Copy `.env.example` to `.env` and fill in your own secrets (never commit `.env`).
2. Install & verify:
   ```bash
   npm install
   npm run typecheck
   npm test
   ```
