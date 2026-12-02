# SenAI (`senai.uk`) — Public Site & Architecture Scan

> **Scan Date:** 2026-12-03  
> **Scope & Compliance:** Only publicly accessible endpoints (`200 OK`) and public search-indexed data were inspected. Pages returning Cloudflare `403` challenges were **not** bypassed.

---

## 1. Sitemap & Route Inventory (`https://senai.uk/sitemap.xml` — `200 OK`)

| Route | HTTP Status (Direct) | Purpose |
| --- | --- | --- |
| `/` | `403` (Cloudflare) | Landing page & main product overview |
| `/pricing` | `403` (Cloudflare) | Free tier vs. one-time Lifetime Premium licence key (~£10) |
| `/reviews` | `403` (Cloudflare) | Discord-linked user reviews with vote fairness check |
| `/earn` | `403` (Cloudflare) | Referral program ("Earn £1.00 a referral", 30-day referral cookie) |
| `/flashcards` | `403` (Cloudflare) | Active-recall flashcards study tool |
| `/terms` | `200 OK` | Terms of Service (last updated 31 May 2026) |
| `/privacy` | `200 OK` | Privacy Policy (last updated 16 November 2026) |

---

## 2. How `senai.uk` Works (Observed from `/terms`, `/privacy`, & User Screenshots)

### A. Hybrid Discord Bot + Web Dashboard Architecture
- **Discord Bot (Primary Automation Interface):**
  - Handles the **Join Queue** modal (`/queue`):
    - **Platforms:** Maths (Sparx Maths), Science (Sparx Science), Reader (Sparx Reader), Tassomai, LanguageNut, SentenceBuilders, Bedrock, etc., each with live status (`Working`).
    - **Auth Inputs:** School (for Sparx), Username/Email, Password, Login Type (`Normal`, `Google`, `Microsoft`), OR **Bookmarklet Login** (`xjavascript:import('https://api.senai.uk/bm/<code>')` with a 5-minute expiry).
  - Runs tasks via a **job queue** and sends **live DM progress updates** to the user.
- **Web Dashboard (`senai.uk`):**
  - **Channels:** Web-based chat that syncs with Discord server channels (supports drafts, themes, favourite GIFs).
  - **Papers:** Past-paper practice & paper builder with customizable wallpaper and ambient sound settings.
  - **Flashcards:** Active-recall revision cards.
  - **Theme & Layout:** Dark / Light / System mode, custom accent colour, collapsible sidebar.

### B. Accounts, Storage & Security Model
- **User Accounts:** Personal email + hashed password or **Google OAuth** (school/institution emails blocked at sign-up).
- **Discord Linking:** Links Discord ID, username, and avatar for bot access, student verification, and Premium key redemption.
- **Encrypted Homework Credentials:** Saved homework platform accounts are stored encrypted, alongside task logs (platform + timestamp).
- **Monetization (Reference Only):** Free tier + one-time lifetime Premium key via Stripe / licence key redemption (our open-source project will be MIT-licensed and self-hostable with optional BYOK/community mode).
