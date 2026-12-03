import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder
} from "discord.js";
import { SUPPORTED_PLATFORMS, type HomeworkAttemptRecord } from "@openstudy/core";
import type { BillingConfig } from "@openstudy/api/src/billing.js";
import type { Flashcard } from "@openstudy/tutor";

export interface PanelBrandOptions {
  brandName?: string;
  faqUrl?: string;
  premiumUrl?: string;
  premiumPriceLabel?: string;
}

/**
 * Builds the basic FAQ embed with strictly NO emojis, explaining safety,
 * supported platforms, queue timing options, and device support.
 */
export function buildFaqEmbed(opts: PanelBrandOptions = {}): EmbedBuilder {
  const brand = opts.brandName ?? "OpenStudy Learning Platform";
  const platformNames = SUPPORTED_PLATFORMS.map((p) => p.name).join(", ");

  return new EmbedBuilder()
    .setTitle(`Using ${brand} - Frequently Asked Questions`)
    .setColor(0x5865f2)
    .addFields(
      {
        name: "Which platforms do you support?",
        value: `We currently support ${platformNames}, and more.`
      },
      {
        name: "Is it safe?",
        value:
          "Credentials and session tokens are encrypted in transit and at rest, or you can use one-time Bookmarklet Login without sharing any password."
      },
      {
        name: "How fast does it complete homework?",
        value:
          "You can choose Instant mode for immediate completion, Fake Time mode (`fake 30`) for instant speed with simulated study time logged, or Real-Time Interval mode (1 to 150 minutes) with natural review passes."
      },
      {
        name: "How do I track progress?",
        value:
          "The bot sends live updates directly to your Discord DMs showing queue position, active question progress, review corrections, and completion summaries."
      },
      {
        name: "Can I use this on my phone?",
        value:
          "Yes, any device with Discord installed works directly with the bot, plus the web dashboard for past papers and revision."
      }
    );
}

/**
 * Builds the Queue panel embed and 3-row button layout matching the OpenStudy Learning Platform panel.
 */
export function buildQueuePanel(opts: PanelBrandOptions = {}) {
  const brand = opts.brandName ?? "OpenStudy Learning Platform";
  const faqUrl = opts.faqUrl ?? "http://localhost:3000/faq";

  const embed = new EmbedBuilder()
    .setTitle(brand)
    .setColor(0x5865f2)
    .setDescription(
      [
        `[FAQ](${faqUrl})`,
        "",
        "Your gateway to personalised AI tutoring and homework assistance.",
        "Press the `Join Queue` button below to start a session or choose a study tool.",
        "",
        "**Notes**",
        "• Get personalised help and revision based on your homework",
        "• Supports Instant, Fake Time (`fake 30`), or Real-Time intervals up to 2h 30m",
        "• Live progress updates sent straight to your Discord DMs",
        "• Secure encrypted sessions and one-time bookmarklet login"
      ].join("\n")
    );

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("queue:join")
      .setLabel("Join Queue")
      .setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("queue:check").setLabel("Check Queue").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:tutorials").setLabel("Tutorials").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:slots").setLabel("View Slots").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:history").setLabel("History").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:settings").setLabel("Settings").setStyle(ButtonStyle.Primary)
  );

  const row3 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("queue:feedback")
      .setLabel("Feedback & Suggestions")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:tutorials").setLabel("Revision").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:papers").setLabel("Question Paper").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("queue:samplepaper").setLabel("Sample Paper").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2, row3] };
}

/**
 * Builds the Premium / Supporter panel matching the last screenshot.
 */
export function buildPremiumPanel(opts: PanelBrandOptions = {}) {
  const priceLabel = opts.premiumPriceLabel ?? "£10 once - unlimited access";
  const premiumUrl = opts.premiumUrl ?? "http://localhost:3000/premium";

  const headerEmbed = new EmbedBuilder()
    .setTitle("- Premium -")
    .setDescription(`**${priceLabel}**`)
    .setColor(0x5865f2);

  const featuresEmbed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setDescription(
      [
        "• AI homework bot",
        `• ${SUPPORTED_PLATFORMS.length}+ platforms supported`,
        "• Past paper question generator",
        "• Revision teacher from your homework",
        "• Instant or custom 2h 30m pacing",
        "• Live DM progress tracking",
        "• Easy to use UI"
      ].join("\n")
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setLabel("Premium").setStyle(ButtonStyle.Link).setURL(premiumUrl)
  );

  return { embeds: [headerEmbed, featuresEmbed], components: [row] };
}

/**
 * Builds the 13+ platform dropdown matching the Join Queue modal/selector.
 */
export function buildPlatformSelectRow() {
  const menu = new StringSelectMenuBuilder()
    .setCustomId("queue:select_platform")
    .setPlaceholder("Select a homework platform")
    .addOptions(
      SUPPORTED_PLATFORMS.map((p) => ({
        label: p.name,
        value: p.id,
        description: `${p.description} (${p.status === "working" ? "Working" : p.status})`
      }))
    );

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

/**
 * First-time /login & Account Management welcome onboarding embed + "Let's go!" button.
 */
export function buildWelcomePanel(opts: PanelBrandOptions = {}) {
  const brand = opts.brandName ?? "OpenStudy";
  const embed = new EmbedBuilder()
    .setTitle(`Welcome to ${brand}!`)
    .setColor(0x5865f2)
    .setDescription(
      [
        "Hey there! Looks like this is your first time here, so here is a quick rundown:",
        "",
        "**How it works**",
        `Pick your homework platform, enter your login details or use a one-time bookmarklet, and ${brand} will complete your homework.`,
        "",
        "**Save your credentials**",
        "After your first run, you can save your account (up to 25 per platform) so you can queue up even faster next time.",
        "",
        "**Adjust timings**",
        "Choose Instant mode or tweak a custom interval up to 2 hours 30 minutes so it looks natural, including review corrections.",
        "",
        "**Your Privacy**",
        "Your credentials are only stored if you choose to save them, and are encrypted in transit and at rest using AES-256-GCM."
      ].join("\n")
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("login:lets_go").setLabel("Let's go!").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("login:bookmarklet").setLabel("Bookmarklet Login").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

/**
 * Leave a Review prompt shown after homework runs or history lookups.
 */
export function buildLeaveReviewPanel(reviewsUrl = "http://localhost:3000/reviews") {
  const embed = new EmbedBuilder()
    .setTitle("Leave a Review")
    .setColor(0x5865f2)
    .setDescription(
      [
        "Do you like using our study bot? Tell us why!",
        "",
        "Hit the button below to write a review, it takes 30 seconds.",
        `Approved reviews go to the reviews channel and ${reviewsUrl} for everyone to see.`
      ].join("\n")
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("review:open_modal").setLabel("Write a Review").setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

export interface HistoryEntryView {
  platform: string;
  taskName: string;
  dateLabel: string;
}

/**
 * Staff/Mod/Admin ?history @user embed with [REDACTED] account, filters, and pagination.
 */
export function buildHistoryPanel(
  targetUserId: string,
  entries: HistoryEntryView[],
  page = 1,
  totalPages = 1
) {
  const lines =
    entries.length === 0
      ? ["No homework history recorded for this user yet."]
      : entries.map(
          (e, i) =>
            `${i + 1}. **${e.platform}**\nAccount: \`[REDACTED]\`\nName: \`${e.taskName}\`\nDate: ${e.dateLabel}`
        );

  const embed = new EmbedBuilder()
    .setTitle("History")
    .setColor(0x5865f2)
    .setDescription(lines.join("\n\n"));

  const platformFilter = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`history:filter_platform:${targetUserId}`)
      .setPlaceholder("Filter by platform")
      .addOptions(
        [{ label: "All platforms", value: "all" }].concat(
          SUPPORTED_PLATFORMS.map((p) => ({ label: p.name, value: p.id }))
        )
      )
  );

  const taskFilter = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`history:filter_task:${targetUserId}`)
      .setPlaceholder("All tasks")
      .addOptions([
        { label: "All tasks", value: "all" },
        { label: "Completed", value: "completed" },
        { label: "Queued / Running", value: "active" }
      ])
  );

  const navRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`history:first:${targetUserId}`).setLabel("<<").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`history:prev:${targetUserId}`).setLabel("<").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("history:page_indicator")
      .setLabel(`${page} of ${Math.max(1, totalPages)}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder().setCustomId(`history:next:${targetUserId}`).setLabel(">").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`history:last:${targetUserId}`).setLabel(">>").setStyle(ButtonStyle.Secondary)
  );

  const dmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`history:dm:${targetUserId}`).setLabel("View in DMs").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [platformFilter, taskFilter, navRow, dmRow] };
}

/**
 * Screenshot 1: Join Queue -> Pick a login (+ New Login / Bookmarklet Login / ?)
 */
export function buildPickLoginPanel() {
  const embed = new EmbedBuilder()
    .setTitle("Join Queue")
    .setColor(0x5865f2)
    .setDescription("Pick a login");

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("login:new_login").setLabel("+ New Login").setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("login:bookmarklet_picker")
      .setLabel("Bookmarklet Login")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("login:help").setLabel("?").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

/**
 * Screenshots 4-6: Bookmarklet Login -> Pick a platform + < Back | PC | iPhone
 */
export function buildBookmarkletPickerPanel(selectedPlatformId?: string) {
  const embed = new EmbedBuilder()
    .setTitle("Bookmarklet Login")
    .setColor(0x5865f2)
    .setDescription("Pick a platform");

  const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("bm:select_platform")
      .setPlaceholder(
        selectedPlatformId
          ? SUPPORTED_PLATFORMS.find((p) => p.id === selectedPlatformId)?.name ?? selectedPlatformId
          : "Select a platform"
      )
      .addOptions(
        SUPPORTED_PLATFORMS.map((p) => ({
          label: p.name,
          value: p.id,
          description: `${p.description} (Working)`,
          default: p.id === selectedPlatformId
        }))
      )
  );

  const platformTag = selectedPlatformId ?? "century";
  const deviceRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("bm:back").setLabel("< Back").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bm:guide:pc:${platformTag}`).setLabel("PC").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bm:guide:iphone:${platformTag}`).setLabel("iPhone").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [selectRow, deviceRow] };
}

/**
 * Screenshot 7: Tailored Bookmarklet Login guide for selected platform (e.g. Century) & device (PC / iPhone).
 */
export function buildBookmarkletGuideEmbed(
  platformName: string,
  device: "pc" | "iphone",
  scriptText: string
): EmbedBuilder {
  const steps =
    device === "pc"
      ? [
          `1. Open **${platformName}** in your browser and make sure you are logged in`,
          "2. Copy the script below",
          "3. Paste it into your browser address bar",
          "4. Delete the `x` at the very start of the text",
          "5. Press Enter"
        ]
      : [
          `1. Open **${platformName}** in Safari on your iPhone and make sure you are logged in`,
          "2. Bookmark any page, then edit that bookmark",
          "3. Paste the script below as the URL and delete the `x` at the very start",
          "4. Save the bookmark and tap it while the platform tab is open"
        ];

  return new EmbedBuilder()
    .setTitle(`Bookmarklet Login - ${platformName} (${device === "pc" ? "PC" : "iPhone"})`)
    .setColor(0x5865f2)
    .setDescription(
      [
        "Log in via a one-time script. No extensions or passwords needed.",
        "",
        "**How it works:**",
        ...steps,
        "",
        `The script must be run while the **${platformName}** tab is open.`,
        "Warning: If you do not delete the `x`, the script will not run.",
        "",
        `\`${scriptText}\``,
        "",
        "**Waiting for you...**",
        "Expires in `5 minutes`"
      ].join("\n")
    );
}

/**
 * Interactive Revision menu: pick a previously completed homework run OR enter topic/chapter/link.
 */
export function buildRevisionSelectorPanel(previousAttempts: HomeworkAttemptRecord[]) {
  const uniqueTopics = new Map<string, HomeworkAttemptRecord>();
  for (const att of previousAttempts) {
    const key = `${att.platform}::${att.topic}`;
    if (!uniqueTopics.has(key)) uniqueTopics.set(key, att);
  }
  const options = [...uniqueTopics.values()].slice(0, 25).map((att) => ({
    label: `${att.subject}: ${att.topic}`.slice(0, 100),
    value: `${att.subject}::${att.topic}`,
    description: `From ${att.platform} homework`.slice(0, 100)
  }));

  const embed = new EmbedBuilder()
    .setTitle("Revision Teacher (Easy Notes + Real-Life Examples)")
    .setColor(0x5865f2)
    .setDescription(
      "Pick a homework topic you completed before from the menu below, or click **Enter Topic / Chapter / Link**."
    );

  const components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (options.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("revise:select_hw")
          .setPlaceholder("Select previous homework to revise")
          .addOptions(options)
      )
    );
  }

  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("revise:custom_modal")
        .setLabel("Enter Topic / Chapter / Link")
        .setStyle(ButtonStyle.Primary)
    )
  );

  return { embeds: [embed], components };
}

/**
 * Interactive Question Paper & Sample Exam menu: pick previous homework OR enter Grade / School / Chapters.
 */
export function buildPaperSelectorPanel(previousAttempts: HomeworkAttemptRecord[]) {
  const uniqueTopics = new Map<string, HomeworkAttemptRecord>();
  for (const att of previousAttempts) {
    const key = `${att.subject}::${att.topic}`;
    if (!uniqueTopics.has(key)) uniqueTopics.set(key, att);
  }
  const options = [...uniqueTopics.values()].slice(0, 25).map((att) => ({
    label: `${att.subject}: ${att.topic}`.slice(0, 100),
    value: `${att.subject}::${att.topic}`,
    description: `Based on ${att.platform} performance`.slice(0, 100)
  }));

  const embed = new EmbedBuilder()
    .setTitle("Question Paper & Full Sample Exam Generator")
    .setColor(0x5865f2)
    .setDescription(
      "Select previous homework to generate a targeted paper, or enter your **Grade, School & Chapters**."
    );

  const components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (options.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("paper:select_hw")
          .setPlaceholder("Select previous homework for paper")
          .addOptions(options)
      )
    );
  }

  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("paper:prep_modal")
        .setLabel("School Prep Paper")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("paper:sample_modal")
        .setLabel("Full Exam Sample Paper")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

/**
 * Paywall panel showing configured payment methods (Stripe, Link, Crypto, UPI, Discord Ticket, or Free Trial).
 */
export function buildPaywallPanel(cfg: BillingConfig) {
  const lines = [
    `This feature requires **Premium** (${cfg.priceLabel}) or an active **14-day Free Trial**.`,
    ""
  ];
  if (cfg.enabledMethods.includes("crypto") && cfg.cryptoAddress) {
    lines.push(`**Crypto (${cfg.cryptoNetwork ?? "USDT"}):** \`${cfg.cryptoAddress}\``);
  }
  if (cfg.enabledMethods.includes("upi") && cfg.upiId) {
    lines.push(`**UPI ID:** \`${cfg.upiId}\``);
  }
  if (cfg.enabledMethods.includes("ticket")) {
    lines.push("**Manual Verification:** Open a Premium Verification ticket in the support channel.");
  }

  const embed = new EmbedBuilder()
    .setTitle("Premium Required")
    .setColor(0x5865f2)
    .setDescription(lines.join("\n"));

  const row = new ActionRowBuilder<ButtonBuilder>();
  if (cfg.enabledMethods.includes("stripe") && cfg.stripeCheckoutUrl) {
    row.addComponents(
      new ButtonBuilder().setLabel("Pay with Stripe").setStyle(ButtonStyle.Link).setURL(cfg.stripeCheckoutUrl)
    );
  }
  if (cfg.enabledMethods.includes("link") && cfg.customPaymentLink) {
    row.addComponents(
      new ButtonBuilder().setLabel("Payment Link").setStyle(ButtonStyle.Link).setURL(cfg.customPaymentLink)
    );
  }
  if (cfg.enabledMethods.includes("ticket")) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId("ticket:premium")
        .setLabel("Verify via Ticket")
        .setStyle(ButtonStyle.Primary)
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId("paywall:redeem_key")
      .setLabel("Redeem Key")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

/**
 * Interactive /flashcards Discord embed with Flip, SM-2 rating buttons, and Web profile link.
 */
export function buildFlashcardPanel(
  card: Flashcard,
  dueCount: number,
  showAnswer = false,
  webUrl = "http://localhost:3000/flashcards"
) {
  const embed = new EmbedBuilder()
    .setTitle(`Flashcards - ${card.subject}: ${card.topic}`)
    .setColor(0x5865f2)
    .setDescription(
      showAnswer
        ? `**Question:**\n${card.front}\n\n**Answer:**\n${card.back}\n\n*Due cards remaining: ${dueCount} | Interval: ${card.intervalDays}d*`
        : `**Question:**\n${card.front}\n\n*Click **Show Answer** to flip. Due cards remaining: ${dueCount}*`
    );

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`fc:flip:${card.id}`)
      .setLabel(showAnswer ? "Hide Answer" : "Show Answer")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setLabel("Open on Website").setStyle(ButtonStyle.Link).setURL(webUrl)
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`fc:rate:${card.id}:0`).setLabel("Again").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`fc:rate:${card.id}:1`).setLabel("Hard").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`fc:rate:${card.id}:2`).setLabel("Good").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`fc:rate:${card.id}:3`).setLabel("Easy").setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

/**
 * Builds the AI Revision session launcher embed sent via `!revision #channel`.
 */
export function buildRevisionPanel(opts: PanelBrandOptions & { publicBaseUrl?: string } = {}) {
  const brand = opts.brandName ?? "OpenStudy";
  const websiteUrl = `${(opts.publicBaseUrl ?? "http://localhost:3000").replace(/\/$/, "")}/#revision`;

  const embed = new EmbedBuilder()
    .setTitle(`${brand} AI Revision`)
    .setColor(0x5865f2)
    .setDescription(
      [
        "Master any topic with your intelligent 24/7 personal study partner.",
        "High-quality personalized explanations, active recall drills, and step-by-step problem walkthroughs."
      ].join("\n")
    )
    .addFields({
      name: "__Core Capabilities__",
      value: [
        "• **Active Recall & Quizzing:** Interactive questions that test and cement your understanding",
        "• **Step-by-Step Problem Solving:** Deep mathematical & scientific walkthroughs with clear logic",
        "• **Curriculum-Aligned:** Supports GCSE, A-Level, KS3, and international syllabuses",
        "• **Private Study Channel:** A private channel just for you and the tutor — ask follow-up questions at your own pace"
      ].join("\n")
    })
    .setFooter({ text: `Exclusive to ${brand} Premium, Lifetime, and Staff members.` });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("revision:start")
      .setLabel("Start Revision Session")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setLabel("Open on Website")
      .setStyle(ButtonStyle.Link)
      .setURL(websiteUrl)
  );

  return { embeds: [embed], components: [row] };
}
