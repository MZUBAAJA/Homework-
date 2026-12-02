import {
  ActionRowBuilder,
  Client,
  GatewayIntentBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Interaction
} from "discord.js";
import { SUPPORTED_PLATFORMS, type LoginType, type PacingMode, type PlatformId } from "@openstudy/core";
import { FreeTrialManager } from "@openstudy/api/src/antiAlt.js";
import { BookmarkletStore } from "@openstudy/api/src/bookmarklet.js";
import { BillingManager, loadBillingConfigFromEnv } from "@openstudy/billing";
import { HomeworkSolver } from "@openstudy/solver";
import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import {
  FlashcardManager,
  PerformanceStore,
  QuestionPaperGenerator,
  RevisionTeacher,
  type FlashcardRating
} from "@openstudy/tutor";
import {
  PLATFORM_BRIDGE_CONFIGS,
  PlaywrightPlatformBridge,
  runUrlHomeworkJob
} from "@openstudy/worker";
import { handlePrefixCommand } from "./commands.js";
import { GuildConfigStore } from "./guildConfig.js";
import {
  buildBookmarkletGuideEmbed,
  buildBookmarkletPickerPanel,
  buildFlashcardPanel,
  buildPaperSelectorPanel,
  buildPaywallPanel,
  buildPickLoginPanel,
  buildPlatformSelectRow,
  buildRevisionSelectorPanel,
  buildWelcomePanel,
  type PanelBrandOptions
} from "./panels.js";
import { QueueManager } from "./queueManager.js";

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Missing DISCORD_TOKEN in environment. Copy .env.example to .env first.");
  process.exit(1);
}

const brandOpts: PanelBrandOptions = {
  brandName: process.env.BOT_BRAND_NAME ?? "OpenStudy Learning Platform",
  faqUrl: process.env.PUBLIC_FAQ_URL ?? "http://localhost:3000/faq",
  premiumUrl: process.env.PREMIUM_URL ?? "http://localhost:3000/premium",
  premiumPriceLabel: process.env.PREMIUM_PRICE_LABEL ?? "£10 once - unlimited access"
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ]
});

const guildStore = new GuildConfigStore(process.env.GUILD_CONFIG_PATH ?? "./data/guild-configs.json");
const pool = new KeyPool();
if (process.env.NVIDIA_API_KEYS) pool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
if (process.env.GEMINI_API_KEYS) pool.importFromText("gemini", process.env.GEMINI_API_KEYS);
if (process.env.GROQ_API_KEYS) pool.importFromText("groq", process.env.GROQ_API_KEYS);
if (process.env.OPENAI_API_KEYS) pool.importFromText("openai", process.env.OPENAI_API_KEYS);

const fleet = new FleetClient(pool);
const solver = new HomeworkSolver(fleet);
const perfStore = new PerformanceStore();
const teacher = new RevisionTeacher(fleet, perfStore);
const paperGen = new QuestionPaperGenerator(fleet, perfStore);
const flashcardMgr = new FlashcardManager(perfStore, fleet);
const trialManager = new FreeTrialManager();
const bookmarkletStore = new BookmarkletStore();
const billing = new BillingManager(loadBillingConfigFromEnv(), trialManager);

const sendDm = async (discordUserId: string, text: string) => {
  const user = await client.users.fetch(discordUserId).catch(() => null);
  if (user) {
    await user.send(text).catch(() => undefined);
  }
};

const queueManager = new QueueManager(sendDm, async (job) => {
  const bridge = new PlaywrightPlatformBridge();
  try {
    await bridge.launch(process.env.HEADLESS !== "false");
    if (job.authMode === "credentials" && job.username && job.password) {
      const loginRes = await bridge.loginWithCredentials({
        platform: job.platform,
        schoolName: job.school,
        emailOrUsername: job.username,
        password: job.password,
        loginType: job.loginType ?? "normal"
      });
      if (!loginRes.ok) {
        await sendDm(job.discordUserId, `[${job.platform}] ${loginRes.reason ?? "Login paused."}`);
        return;
      }
    }

    const targetUrl = job.homeworkUrl ?? PLATFORM_BRIDGE_CONFIGS[job.platform].loginUrl;
    await bridge.navigate(targetUrl);
    const questions = await bridge.extractQuestions();
    await runUrlHomeworkJob(
      {
        jobId: job.jobId,
        homeworkUrl: targetUrl,
        platform: job.platform,
        pacingMode: job.pacingMode,
        targetDurationMinutes: job.targetDurationMinutes,
        questions
      },
      {
        solver,
        browser: bridge,
        onProgress: async (ev) => {
          await sendDm(job.discordUserId, `[${job.platform} | ${job.jobId}] ${ev.detail}`);
        }
      }
    );

    perfStore.recordAttempt({
      id: job.jobId,
      userId: job.discordUserId,
      platform: job.platform,
      subject: job.platform,
      topic: `${job.platform} homework`,
      questionPrompt: questions[0]?.prompt ?? "Completed session",
      correctOnFirstTry: true,
      neededCorrection: job.pacingMode === "interval",
      timestamp: Date.now()
    });
  } finally {
    await bridge.close();
  }
});

const publicBaseUrl = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
const onboardedUsers = new Set<string>();

client.once("ready", async () => {
  await client.application?.commands
    .set([
      { name: "login", description: "Manage saved homework accounts or bookmarklet login" },
      { name: "freetrial", description: "Verify via Discord OAuth to claim your 14-day free trial" },
      { name: "revise", description: "Easy ELI5 revision notes from past homework, topic, chapter, or link" },
      { name: "questionpaper", description: "Generate a preparatory question paper for your school & grade" },
      { name: "samplepaper", description: "Generate a full exam-mode sample paper with mark scheme" },
      { name: "flashcards", description: "Study spaced-repetition flashcards synced with your web profile" }
    ])
    .catch(() => undefined);
});

function userHasPremium(userId: string, guildId: string | null, memberRoleIds: string[]): boolean {
  if (billing.hasAccess(userId).allowed) return true;
  if (guildId) {
    const cfg = guildStore.get(guildId);
    if (cfg.premiumRoleId && memberRoleIds.includes(cfg.premiumRoleId)) return true;
  }
  return false;
}

client.on("messageCreate", async (message) => {
  await handlePrefixCommand(message, guildStore, brandOpts, { queueManager, publicBaseUrl });
});

client.on("interactionCreate", async (interaction: Interaction) => {
  const memberRoleIds =
    interaction.inGuild() && interaction.member && "roles" in interaction.member
      ? Array.isArray(interaction.member.roles)
        ? interaction.member.roles
        : [...interaction.member.roles.cache.keys()]
      : [];

  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === "login") {
      onboardedUsers.add(interaction.user.id);
      await interaction.reply({ ...buildWelcomePanel(brandOpts), ephemeral: true });
      return;
    }
    if (interaction.commandName === "freetrial") {
      const verifyUrl = `${publicBaseUrl.replace(/\/$/, "")}/auth/discord/start`;
      await interaction.reply({
        content: `Verify via Discord OAuth on your Wi-Fi or mobile ISP data (VPNs are blocked) for your **14-day free trial**:\n${verifyUrl}`,
        ephemeral: true
      });
      return;
    }
    if (interaction.commandName === "revise") {
      if (!userHasPremium(interaction.user.id, interaction.guildId, memberRoleIds)) {
        await interaction.reply({ ...buildPaywallPanel(billing.getConfig()), ephemeral: true });
        return;
      }
      await interaction.reply({
        ...buildRevisionSelectorPanel(perfStore.getUserAttempts(interaction.user.id)),
        ephemeral: true
      });
      return;
    }
    if (interaction.commandName === "questionpaper" || interaction.commandName === "samplepaper") {
      if (!userHasPremium(interaction.user.id, interaction.guildId, memberRoleIds)) {
        await interaction.reply({ ...buildPaywallPanel(billing.getConfig()), ephemeral: true });
        return;
      }
      await interaction.reply({
        ...buildPaperSelectorPanel(perfStore.getUserAttempts(interaction.user.id)),
        ephemeral: true
      });
      return;
    }
    if (interaction.commandName === "flashcards") {
      let due = flashcardMgr.getDueCards(interaction.user.id);
      if (due.length === 0) {
        await flashcardMgr.generateForUser(interaction.user.id);
        due = flashcardMgr.getDueCards(interaction.user.id);
      }
      const card = due[0] ?? flashcardMgr.listUserCards(interaction.user.id)[0];
      if (!card) {
        await interaction.reply({ content: "No flashcards available yet.", ephemeral: true });
        return;
      }
      await interaction.reply({
        ...buildFlashcardPanel(card, due.length, false, `${publicBaseUrl.replace(/\/$/, "")}/flashcards`),
        ephemeral: true
      });
      return;
    }
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith("fc:flip:")) {
      const cardId = interaction.customId.replace("fc:flip:", "");
      const card = flashcardMgr.listUserCards(interaction.user.id).find((c) => c.id === cardId);
      if (!card) {
        await interaction.reply({ content: "Flashcard not found.", ephemeral: true });
        return;
      }
      const due = flashcardMgr.getDueCards(interaction.user.id);
      await interaction.update(
        buildFlashcardPanel(card, due.length, true, `${publicBaseUrl.replace(/\/$/, "")}/flashcards`)
      );
      return;
    }

    if (interaction.customId.startsWith("fc:rate:")) {
      const [, , cardId, ratingStr] = interaction.customId.split(":");
      const rating = Number(ratingStr) as FlashcardRating;
      if (cardId) flashcardMgr.reviewCard(interaction.user.id, cardId, rating);
      const due = flashcardMgr.getDueCards(interaction.user.id);
      if (due.length === 0) {
        await interaction.update({
          content: "All due flashcards reviewed! Check your profile on the website anytime.",
          embeds: [],
          components: []
        });
        return;
      }
      await interaction.update(
        buildFlashcardPanel(due[0]!, due.length, false, `${publicBaseUrl.replace(/\/$/, "")}/flashcards`)
      );
      return;
    }

    if (interaction.customId === "queue:join" || interaction.customId === "queue:settings") {
      if (!onboardedUsers.has(interaction.user.id)) {
        onboardedUsers.add(interaction.user.id);
        await interaction.reply({ ...buildWelcomePanel(brandOpts), ephemeral: true });
        return;
      }
      await interaction.reply({ ...buildPickLoginPanel(), ephemeral: true });
      return;
    }

    if (interaction.customId === "login:lets_go") {
      onboardedUsers.add(interaction.user.id);
      await interaction.reply({ ...buildPickLoginPanel(), ephemeral: true });
      return;
    }

    if (interaction.customId === "login:new_login") {
      await interaction.reply({
        content: "Choose a platform below to add your encrypted login or join the queue:",
        components: [buildPlatformSelectRow()],
        ephemeral: true
      });
      return;
    }

    if (interaction.customId === "login:bookmarklet_picker" || interaction.customId === "login:bookmarklet") {
      await interaction.reply({ ...buildBookmarkletPickerPanel(), ephemeral: true });
      return;
    }

    if (interaction.customId === "bm:back") {
      await interaction.update(buildPickLoginPanel());
      return;
    }

    if (interaction.customId.startsWith("bm:guide:")) {
      const [, , deviceRaw, platformId] = interaction.customId.split(":");
      const device = deviceRaw === "iphone" ? "iphone" : "pc";
      const platformInfo = SUPPORTED_PLATFORMS.find((p) => p.id === platformId);
      const platform = platformInfo?.name ?? platformId ?? "Century";
      const { scriptText } = bookmarkletStore.create(
        interaction.user.id,
        (platformInfo?.id ?? "century") as PlatformId,
        publicBaseUrl
      );
      await interaction.reply({
        embeds: [buildBookmarkletGuideEmbed(platform, device, scriptText)],
        ephemeral: true
      });
      return;
    }

    if (interaction.customId === "paywall:redeem_key") {
      const modal = new ModalBuilder()
        .setCustomId("paywall:redeem_modal")
        .setTitle("Redeem Premium Licence Key");
      const keyInput = new TextInputBuilder()
        .setCustomId("licence_key")
        .setLabel("Enter your licence key (OS-XXXX-XXXX-...)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(keyInput));
      await interaction.showModal(modal);
      return;
    }

    if (interaction.customId === "queue:check") {
      const jobs = queueManager.getUserJobs(interaction.user.id);
      const summary =
        jobs.length === 0
          ? "You have no active jobs in the queue."
          : jobs
              .slice(-5)
              .map((j) => `• \`${j.jobId}\` **${j.platform}** - ${j.status}`)
              .join("\n");
      await interaction.reply({ content: summary, ephemeral: true });
      return;
    }

    if (interaction.customId === "queue:slots") {
      const stats = queueManager.getStats();
      await interaction.reply({
        content: `Queue Slots: ${stats.queued} queued, ${stats.running} running, ${stats.completed} completed.`,
        ephemeral: true
      });
      return;
    }

    if (interaction.customId === "queue:tutorials") {
      if (!userHasPremium(interaction.user.id, interaction.guildId, memberRoleIds)) {
        await interaction.reply({ ...buildPaywallPanel(billing.getConfig()), ephemeral: true });
        return;
      }
      const attempts = perfStore.getUserAttempts(interaction.user.id);
      await interaction.reply({ ...buildRevisionSelectorPanel(attempts), ephemeral: true });
      return;
    }

    if (interaction.customId === "queue:papers" || interaction.customId === "queue:samplepaper") {
      if (!userHasPremium(interaction.user.id, interaction.guildId, memberRoleIds)) {
        await interaction.reply({ ...buildPaywallPanel(billing.getConfig()), ephemeral: true });
        return;
      }
      const attempts = perfStore.getUserAttempts(interaction.user.id);
      await interaction.reply({ ...buildPaperSelectorPanel(attempts), ephemeral: true });
      return;
    }
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "bm:select_platform") {
    const selected = interaction.values[0];
    await interaction.update(buildBookmarkletPickerPanel(selected));
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "queue:select_platform") {
    const platformId = interaction.values[0] as PlatformId;
    const info = SUPPORTED_PLATFORMS.find((p) => p.id === platformId);
    const modal = new ModalBuilder()
      .setCustomId(`queue:modal:${platformId}`)
      .setTitle(`Join Queue - ${info?.name ?? platformId}`);

    const schoolInput = new TextInputBuilder()
      .setCustomId("school")
      .setLabel("School (required for Sparx, else blank)")
      .setStyle(TextInputStyle.Short)
      .setRequired(Boolean(info?.requiresSchool));

    const userInput = new TextInputBuilder()
      .setCustomId("username")
      .setLabel("Username / Email (or 'bookmarklet')")
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    const passInput = new TextInputBuilder()
      .setCustomId("password")
      .setLabel("Password (leave blank for bookmarklet)")
      .setStyle(TextInputStyle.Short)
      .setRequired(false);

    const loginTypeInput = new TextInputBuilder()
      .setCustomId("login_type")
      .setLabel("Login Type: normal, google, or microsoft")
      .setStyle(TextInputStyle.Short)
      .setValue("normal")
      .setRequired(false);

    const pacingInput = new TextInputBuilder()
      .setCustomId("pacing")
      .setLabel("Speed: 'instant' or minutes (1 to 150)")
      .setStyle(TextInputStyle.Short)
      .setValue("instant")
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(schoolInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(userInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(passInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(loginTypeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(pacingInput)
    );

    await interaction.showModal(modal);
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === "paywall:redeem_modal") {
    const key = interaction.fields.getTextInputValue("licence_key").trim();
    const ok = billing.redeemLicenceKey(interaction.user.id, key);
    await interaction.reply({
      content: ok
        ? "Premium unlocked! You now have access to Revisions, Question Papers, and Sample Papers."
        : "Invalid or already redeemed licence key.",
      ephemeral: true
    });
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith("queue:modal:")) {
    const platform = interaction.customId.replace("queue:modal:", "") as PlatformId;
    const school = interaction.fields.getTextInputValue("school").trim() || undefined;
    const username = interaction.fields.getTextInputValue("username").trim();
    const password = interaction.fields.getTextInputValue("password").trim() || undefined;
    const loginTypeRaw = (interaction.fields.getTextInputValue("login_type").trim() || "normal").toLowerCase();
    const pacingRaw = interaction.fields.getTextInputValue("pacing").trim().toLowerCase();

    const pacingMode: PacingMode = pacingRaw === "instant" ? "instant" : "interval";
    const targetDurationMinutes = pacingMode === "interval" ? Number(pacingRaw) : 0;
    const authMode = username.toLowerCase() === "bookmarklet" ? "bookmarklet" : "credentials";
    const loginType = (["normal", "google", "microsoft"].includes(loginTypeRaw)
      ? loginTypeRaw
      : "normal") as LoginType;

    try {
      const { job, position } = await queueManager.enqueue({
        discordUserId: interaction.user.id,
        platform,
        school,
        username,
        password,
        authMode,
        loginType,
        pacingMode,
        targetDurationMinutes
      });
      await interaction.reply({
        content: `Queued **${platform}** (Job \`${job.jobId}\`, Position #${position}). Check your DMs for live progress updates.`,
        ephemeral: true
      });
    } catch (err) {
      await interaction.reply({
        content: err instanceof Error ? err.message : "Failed to join queue.",
        ephemeral: true
      });
    }
  }
});

client.login(token);
