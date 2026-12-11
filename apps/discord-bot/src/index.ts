import { pathToFileURL } from "node:url";
import {
  ActionRowBuilder,
  ChannelType,
  Client,
  GatewayIntentBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Interaction
} from "discord.js";
import { SUPPORTED_PLATFORMS, type LoginType, type PacingMode, type PlatformId } from "@openstudy/core";
import { FreeTrialManager } from "@openstudy/api/src/antiAlt.js";
import type { BookmarkletStore } from "@openstudy/api/src/bookmarklet.js";
import { BookmarkletStore as DefaultBookmarkletStore } from "@openstudy/api/src/bookmarklet.js";
import { BillingManager, loadBillingConfigFromEnv } from "@openstudy/api/src/billing.js";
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

export interface DiscordBotDeps {
  publicBaseUrl?: string;
  brandName?: string;
  billing?: BillingManager;
  bookmarklets?: BookmarkletStore;
  flashcardMgr?: FlashcardManager;
  perfStore?: PerformanceStore;
  teacher?: RevisionTeacher;
  paperGen?: QuestionPaperGenerator;
  solver?: HomeworkSolver;
  keyPool?: KeyPool;
  browserSemaphore?: { run: <T>(fn: () => Promise<T>) => Promise<T> };
  onPersist?: () => Promise<void>;
}

export function startDiscordBot(token: string, deps: DiscordBotDeps = {}): Client {
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const brandOpts: PanelBrandOptions = {
    brandName: deps.brandName ?? process.env.BOT_BRAND_NAME ?? "OpenStudy Learning Platform",
    faqUrl: process.env.PUBLIC_FAQ_URL ?? `${publicBaseUrl.replace(/\/$/, "")}/faq`,
    premiumUrl: process.env.PREMIUM_URL ?? `${publicBaseUrl.replace(/\/$/, "")}/premium`,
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
  const pool = deps.keyPool ?? new KeyPool();
  if (!deps.keyPool) {
    if (process.env.NVIDIA_API_KEYS) pool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
    if (process.env.GEMINI_API_KEYS) pool.importFromText("gemini", process.env.GEMINI_API_KEYS);
    if (process.env.GROQ_API_KEYS) pool.importFromText("groq", process.env.GROQ_API_KEYS);
    if (process.env.OPENAI_API_KEYS) pool.importFromText("openai", process.env.OPENAI_API_KEYS);
  }

  const fleet = new FleetClient(pool);
  const solver = deps.solver ?? new HomeworkSolver(fleet);
  const perfStore = deps.perfStore ?? new PerformanceStore();
  const teacher = deps.teacher ?? new RevisionTeacher(fleet, perfStore);
  const paperGen = deps.paperGen ?? new QuestionPaperGenerator(fleet, perfStore);
  const flashcardMgr = deps.flashcardMgr ?? new FlashcardManager(perfStore, fleet);
  const bookmarkletStore = deps.bookmarklets ?? new DefaultBookmarkletStore();
  const billing = deps.billing ?? new BillingManager(loadBillingConfigFromEnv(), new FreeTrialManager());

  const sendDm = async (discordUserId: string, text: string) => {
    const user = await client.users.fetch(discordUserId).catch(() => null);
    if (user) await user.send(text).catch(() => undefined);
  };

  const queueManager = new QueueManager(sendDm, async (job) => {
    const runBrowser = async () => {
      const bridge = new PlaywrightPlatformBridge();
      const unifiedId = `discord:${job.discordUserId}`;
      try {
        await bridge.launch(process.env.HEADLESS !== "false");
        if (job.authMode === "bookmarklet" && job.bookmarkletCode) {
          const captured = bookmarkletStore.consumeDecryptedPayload(job.bookmarkletCode, unifiedId);
          if (!captured) {
            await sendDm(job.discordUserId, `[${job.platform}] Bookmarklet session not captured or expired.`);
            return;
          }
          await bridge.restoreBookmarkletSession(captured);
        } else if (job.authMode === "credentials" && job.username && job.password) {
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

        let targetUrl = job.homeworkUrl ?? PLATFORM_BRIDGE_CONFIGS[job.platform].loginUrl;
        if (!job.homeworkUrl || targetUrl === PLATFORM_BRIDGE_CONFIGS[job.platform].loginUrl) {
          await bridge.navigate(targetUrl);
          const discovered = await bridge.discoverActiveHomeworkUrl(job.platform);
          if (!discovered) {
            throw new Error(
              `No incomplete homework tasks found on ${job.platform}. Check that your session/login is valid and a task is available.`
            );
          }
          targetUrl = discovered;
        }
        await bridge.navigate(targetUrl);
        const questions = await bridge.extractQuestions();
        const result = await runUrlHomeworkJob(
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
          userId: unifiedId,
          platform: job.platform,
          subject: job.platform,
          topic: `${job.platform} homework`,
          questionPrompt: questions[0]?.prompt ?? "Completed session",
          correctOnFirstTry: result.failedQuestionIds.length === 0,
          neededCorrection: job.pacingMode === "interval" || result.failedQuestionIds.length > 0,
          timestamp: Date.now()
        });
      } finally {
        await bridge.close();
      }
    };

    if (deps.browserSemaphore) {
      await deps.browserSemaphore.run(runBrowser);
    } else {
      await runBrowser();
    }
  });

  const onboardedUsers = new Set<string>();

  function userHasPremium(rawDiscordId: string, guildId: string | null, memberRoleIds: string[]): boolean {
    if (billing.hasAccess(`discord:${rawDiscordId}`).allowed) return true;
    if (guildId) {
      const cfg = guildStore.get(guildId);
      if (cfg.premiumRoleId && memberRoleIds.includes(cfg.premiumRoleId)) return true;
    }
    return false;
  }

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

  client.on("messageCreate", async (message) => {
    await handlePrefixCommand(message, guildStore, brandOpts, {
      queueManager,
      publicBaseUrl,
      billing,
      onPersist: deps.onPersist
    });
  });

  client.on("interactionCreate", async (interaction: Interaction) => {
    const unifiedId = `discord:${interaction.user.id}`;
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
          ...buildRevisionSelectorPanel(perfStore.getUserAttempts(unifiedId)),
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
          ...buildPaperSelectorPanel(perfStore.getUserAttempts(unifiedId)),
          ephemeral: true
        });
        return;
      }
      if (interaction.commandName === "flashcards") {
        let due = flashcardMgr.getDueCards(unifiedId);
        if (due.length === 0) {
          await flashcardMgr.generateForUser(unifiedId);
          due = flashcardMgr.getDueCards(unifiedId);
        }
        const card = due[0] ?? flashcardMgr.listUserCards(unifiedId)[0];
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
        const card = flashcardMgr.listUserCards(unifiedId).find((c) => c.id === cardId);
        if (!card) {
          await interaction.reply({ content: "Flashcard not found.", ephemeral: true });
          return;
        }
        const due = flashcardMgr.getDueCards(unifiedId);
        await interaction.update(
          buildFlashcardPanel(card, due.length, true, `${publicBaseUrl.replace(/\/$/, "")}/flashcards`)
        );
        return;
      }

      if (interaction.customId.startsWith("fc:rate:")) {
        const [, , cardId, ratingStr] = interaction.customId.split(":");
        const rating = Number(ratingStr) as FlashcardRating;
        if (cardId) flashcardMgr.reviewCard(unifiedId, cardId, rating);
        const due = flashcardMgr.getDueCards(unifiedId);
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
          unifiedId,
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

      if (interaction.customId === "revision:start") {
        if (!billing.hasAccess(unifiedId).allowed) {
          await interaction.reply({
            content:
              "AI Revision Sessions are exclusive to Premium, Lifetime, and Active Free Trial members. Use `/freetrial` or redeem a licence key first.",
            ephemeral: true
          });
          return;
        }
        const modal = new ModalBuilder()
          .setCustomId("revision:start_modal")
          .setTitle("Start AI Revision Session");
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId("topic")
              .setLabel("Topic or Chapter (e.g. Quadratics, Mitosis)")
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId("grade")
              .setLabel("Grade / Exam Board (e.g. GCSE AQA, Year 10)")
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
          )
        );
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
        await interaction.reply({
          ...buildRevisionSelectorPanel(perfStore.getUserAttempts(unifiedId)),
          ephemeral: true
        });
        return;
      }

      if (interaction.customId === "queue:papers" || interaction.customId === "queue:samplepaper") {
        if (!userHasPremium(interaction.user.id, interaction.guildId, memberRoleIds)) {
          await interaction.reply({ ...buildPaywallPanel(billing.getConfig()), ephemeral: true });
          return;
        }
        await interaction.reply({
          ...buildPaperSelectorPanel(perfStore.getUserAttempts(unifiedId)),
          ephemeral: true
        });
        return;
      }
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "bm:select_platform") {
      await interaction.update(buildBookmarkletPickerPanel(interaction.values[0]));
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "queue:select_platform") {
      const platformId = interaction.values[0] as PlatformId;
      const info = SUPPORTED_PLATFORMS.find((p) => p.id === platformId);
      const modal = new ModalBuilder()
        .setCustomId(`queue:modal:${platformId}`)
        .setTitle(`Join Queue - ${info?.name ?? platformId}`);

      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("school")
            .setLabel("School (required for Sparx, else blank)")
            .setStyle(TextInputStyle.Short)
            .setRequired(Boolean(info?.requiresSchool))
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("username")
            .setLabel("Username / Email (or 'bookmarklet')")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("password")
            .setLabel("Password (leave blank for bookmarklet)")
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("login_type")
            .setLabel("Login Type: normal, google, or microsoft")
            .setStyle(TextInputStyle.Short)
            .setValue("normal")
            .setRequired(false)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("pacing")
            .setLabel("Speed: 'instant', 'fake 30', or mins (1-150)")
            .setStyle(TextInputStyle.Short)
            .setValue("instant")
            .setRequired(true)
        )
      );

      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "revision:start_modal") {
      const topic = interaction.fields.getTextInputValue("topic").trim();
      const gradeOrClass = interaction.fields.getTextInputValue("grade").trim() || undefined;
      await interaction.deferReply({ ephemeral: true });

      const lesson = await teacher.teachImportantTopic({
        userId: unifiedId,
        chosenTopic: topic,
        gradeOrClass
      });

      const websiteUrl = `${publicBaseUrl.replace(/\/$/, "")}/#revision`;
      const channel = interaction.channel;
      if (channel && channel.type === ChannelType.GuildText) {
        try {
          const thread = await channel.threads.create({
            name: `revision-${interaction.user.username}-${topic.slice(0, 24)}`,
            autoArchiveDuration: 1440,
            type: ChannelType.PrivateThread,
            invitable: false
          });
          await thread.members.add(interaction.user.id).catch(() => undefined);
          await thread.send(
            `Welcome <@${interaction.user.id}>! Your private AI Revision session for **${lesson.topic}** is ready.\n\n${lesson.lessonText.slice(0, 1750)}\n\nContinue on the website anytime: ${websiteUrl}`
          );
          await interaction.editReply({
            content: `Private study channel created: <#${thread.id}> (or continue on the website: ${websiteUrl})`
          });
          return;
        } catch {
          // Fall back to ephemeral reply if bot lacks Manage Threads permission
        }
      }

      await interaction.editReply({
        content: `**AI Revision: ${lesson.topic}**\n\n${lesson.lessonText.slice(0, 1750)}\n\nWebsite revision workspace: ${websiteUrl}`
      });
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "paywall:redeem_modal") {
      const key = interaction.fields.getTextInputValue("licence_key").trim();
      const ok = billing.redeemLicenceKey(unifiedId, key);
      if (ok) await deps.onPersist?.().catch(() => undefined);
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

      const isFake = pacingRaw.startsWith("fake");
      const pacingMode: PacingMode = isFake
        ? "fake_time"
        : pacingRaw === "instant"
          ? "instant"
          : "interval";
      const parsedFakeMins = Number(pacingRaw.replace(/^fake(_time)?\s*/i, "").trim() || "30");
      const targetDurationMinutes =
        pacingMode === "fake_time"
          ? Number.isFinite(parsedFakeMins) && parsedFakeMins >= 1
            ? Math.min(parsedFakeMins, 150)
            : 30
          : pacingMode === "interval"
            ? Number(pacingRaw)
            : 0;
      const authMode = username.toLowerCase() === "bookmarklet" ? "bookmarklet" : "credentials";
      const loginType = (["normal", "google", "microsoft"].includes(loginTypeRaw)
        ? loginTypeRaw
        : "normal") as LoginType;

      try {
        const bookmarkletCode =
          authMode === "bookmarklet"
            ? bookmarkletStore.getLatestCodeForUser(unifiedId) ?? undefined
            : undefined;
        const { job, position } = await queueManager.enqueue({
          discordUserId: interaction.user.id,
          platform,
          school,
          username,
          password,
          bookmarkletCode,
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
  return client;
}

// Allow standalone execution ONLY when this exact file is the entrypoint
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href &&
  process.env.DISCORD_TOKEN
) {
  startDiscordBot(process.env.DISCORD_TOKEN);
}
