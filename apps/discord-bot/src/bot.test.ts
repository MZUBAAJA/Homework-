import { describe, expect, it } from "vitest";
import { SUPPORTED_PLATFORMS } from "@openstudy/core";
import { GuildConfigStore, isAdmin, isOwner, isStaff } from "./guildConfig.js";
import {
  buildBookmarkletGuideEmbed,
  buildBookmarkletPickerPanel,
  buildFaqEmbed,
  buildFlashcardPanel,
  buildHistoryPanel,
  buildLeaveReviewPanel,
  buildPaperSelectorPanel,
  buildPaywallPanel,
  buildPickLoginPanel,
  buildPlatformSelectRow,
  buildPremiumPanel,
  buildQueuePanel,
  buildRevisionPanel,
  buildRevisionSelectorPanel,
  buildWelcomePanel
} from "./panels.js";
import { QueueManager } from "./queueManager.js";
import { buildTicketPanel } from "./ticketPanel.js";

describe("GuildConfigStore & Permissions", () => {
  it("enforces owner, admin, and staff role hierarchy", () => {
    const store = new GuildConfigStore();
    const cfg = store.update("g1", {
      adminRoleId: "admin-r",
      staffRoleId: "staff-r",
      premiumRoleId: "prem-r",
      reviewChannelId: "rev-c"
    });
    expect(cfg.reviewChannelId).toBe("rev-c");
    expect(cfg.premiumRoleId).toBe("prem-r");

    const ownerCtx = { userId: "u-owner", guildOwnerId: "u-owner", roleIds: [] };
    const adminCtx = { userId: "u-adm", guildOwnerId: "u-owner", roleIds: ["admin-r"] };
    const staffCtx = { userId: "u-stf", guildOwnerId: "u-owner", roleIds: ["staff-r"] };
    const memberCtx = { userId: "u-mem", guildOwnerId: "u-owner", roleIds: [] };

    expect(isOwner(ownerCtx)).toBe(true);
    expect(isOwner(adminCtx)).toBe(false);
    expect(isAdmin(adminCtx, cfg)).toBe(true);
    expect(isAdmin(staffCtx, cfg)).toBe(false);
    expect(isStaff(staffCtx, cfg)).toBe(true);
    expect(isStaff(memberCtx, cfg)).toBe(false);
  });
});

describe("Discord Panels & Platforms", () => {
  it("builds FAQ embed with zero emojis and lists all 13 platforms", () => {
    const json = buildFaqEmbed().toJSON();
    const text = JSON.stringify(json);
    expect(text).not.toMatch(/[\p{Extended_Pictographic}]/u);
    expect(SUPPORTED_PLATFORMS.length).toBeGreaterThanOrEqual(13);
    expect(text).toContain("SentenceBuilders");
    expect(text).toContain("ActiveHub");
  });

  it("builds Queue and Premium panels and platform selector", () => {
    const queue = buildQueuePanel();
    expect(queue.components.length).toBe(3);
    const queueJson = JSON.stringify(queue.components[2]?.toJSON());
    expect(queueJson).toContain("Revision");
    expect(queueJson).toContain("Question Paper");
    expect(queueJson).toContain("Sample Paper");

    const premium = buildPremiumPanel();
    expect(premium.embeds.length).toBe(2);

    const selectRow = buildPlatformSelectRow().toJSON();
    expect(selectRow.components[0]?.options.length).toBe(SUPPORTED_PLATFORMS.length);

    const welcome = buildWelcomePanel({ brandName: "OpenStudy" });
    expect(welcome.embeds[0]?.toJSON().title).toBe("Welcome to OpenStudy!");
    expect(welcome.components.length).toBe(1);

    const review = buildLeaveReviewPanel("https://example.com/reviews");
    expect(review.embeds[0]?.toJSON().title).toBe("Leave a Review");

    const history = buildHistoryPanel("u-target", [
      { platform: "Reader", taskName: "Signal", dateLabel: "01 Dec 2026" }
    ]);
    const histJson = JSON.stringify(history.embeds[0]?.toJSON());
    expect(histJson).toContain("[REDACTED]");
    expect(history.components.length).toBe(4);

    const pickLogin = buildPickLoginPanel();
    expect(pickLogin.embeds[0]?.toJSON().title).toBe("Join Queue");

    const bmPicker = buildBookmarkletPickerPanel("century");
    expect(bmPicker.components.length).toBe(2);

    const pcGuide = buildBookmarkletGuideEmbed("Century", "pc", "xjavascript:import('https://example.com/bm/140e4a')").toJSON();
    expect(pcGuide.description).toContain("Open **Century** in your browser");
    expect(pcGuide.description).toContain("Delete the `x`");

    const iphoneGuide = buildBookmarkletGuideEmbed("Century", "iphone", "xjavascript:import('https://example.com/bm/140e4a')").toJSON();
    expect(iphoneGuide.description).toContain("Safari on your iPhone");

    const ticket = buildTicketPanel({ brandName: "OpenStudy" });
    expect(ticket.embeds[0]?.toJSON().title).toBe("OpenStudy Rapid Support");
    expect(ticket.components.length).toBe(3);

    const revMenu = buildRevisionSelectorPanel([
      {
        id: "1",
        userId: "u1",
        platform: "maths",
        subject: "Maths",
        topic: "Quadratics",
        questionPrompt: "x^2=9",
        correctOnFirstTry: false,
        neededCorrection: true,
        timestamp: 1
      }
    ]);
    expect(revMenu.components.length).toBe(2);

    const paperMenu = buildPaperSelectorPanel([]);
    expect(paperMenu.embeds[0]?.toJSON().title).toContain("Question Paper");

    const paywall = buildPaywallPanel({
      mode: "paywall",
      enabledMethods: ["stripe", "crypto", "upi", "ticket"],
      priceLabel: "£10 once",
      stripeCheckoutUrl: "https://checkout.stripe.com/test",
      cryptoAddress: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
      upiId: "openstudy@upi"
    });
    const paywallJson = JSON.stringify(paywall.embeds[0]?.toJSON());
    expect(paywallJson).toContain("openstudy@upi");
    expect(paywallJson).toContain("T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb");

    const fcPanel = buildFlashcardPanel(
      {
        id: "fc1",
        userId: "u1",
        subject: "Maths",
        topic: "Quadratics",
        front: "What is the quadratic formula?",
        back: "x = (-b +/- sqrt(b^2 - 4ac)) / 2a",
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 1,
        nextReviewAt: 0,
        createdAt: 0
      },
      3,
      false,
      "https://example.com/flashcards"
    );
    expect(fcPanel.embeds[0]?.toJSON().title).toContain("Flashcards - Maths: Quadratics");
    expect(fcPanel.components.length).toBe(2);
  });
});

describe("QueueManager", () => {
  it("validates 150m max interval and emits DM updates", async () => {
    const dms: string[] = [];
    const qm = new QueueManager((_uid, msg) => {
      dms.push(msg);
    });

    await expect(
      qm.enqueue({
        discordUserId: "u1",
        platform: "maths",
        authMode: "credentials",
        pacingMode: "interval",
        targetDurationMinutes: 151
      })
    ).rejects.toThrow("150 minutes");

    const { job, position } = await qm.enqueue({
      discordUserId: "u1",
      platform: "maths",
      school: "Lake Road Academy",
      authMode: "credentials",
      loginType: "normal",
      pacingMode: "interval",
      targetDurationMinutes: 45
    });

    expect(position).toBe(1);
    expect(dms[0]).toContain("maths");
    await qm.reportProgress(job.jobId, "correcting", "Reviewing Q3 after 3 minutes");
    expect(dms[1]).toContain("Reviewing Q3");
  });

  it("executes queued jobs via wired worker executor and scrubs plaintext password after run", async () => {
    const executedIds: string[] = [];
    const qm = new QueueManager(undefined, async (job) => {
      executedIds.push(job.jobId);
      expect(job.password).toBe("secretPass");
    });

    const { job } = await qm.enqueue({
      discordUserId: "u2",
      platform: "maths",
      username: "student@school.uk",
      password: "secretPass",
      authMode: "credentials",
      pacingMode: "instant"
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(executedIds).toContain(job.jobId);
    expect(job.status).toBe("completed");
    expect(job.password).toBeUndefined();
  });

  it("builds the AI Revision embed with Start Revision Session and Website buttons", () => {
    const panel = buildRevisionPanel({ brandName: "OpenStudy", publicBaseUrl: "https://study.example.com" });
    const json = panel.embeds[0]!.toJSON();
    expect(json.title).toBe("OpenStudy AI Revision");
    expect(json.fields?.[0]?.value).toContain("Active Recall & Quizzing");
    expect(json.fields?.[0]?.value).toContain("Private Study Channel");
    expect(panel.components[0]?.components).toHaveLength(2);
  });
});
