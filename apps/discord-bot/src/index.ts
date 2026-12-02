import {
  ActionRowBuilder,
  Client,
  GatewayIntentBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Interaction
} from "discord.js";
import { SUPPORTED_PLATFORMS, type LoginType, type PacingMode, type PlatformId } from "@senai/core";
import { BillingManager, loadBillingConfigFromEnv } from "@senai/billing";
import { FleetClient, KeyPool } from "@senai/token-fleet";
import { PerformanceStore, QuestionPaperGenerator, RevisionTeacher } from "@senai/tutor";
import { handlePrefixCommand } from "./commands.js";
import { GuildConfigStore } from "./guildConfig.js";
import {
  buildBookmarkletGuideEmbed,
  buildBookmarkletPickerPanel,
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
const fleet = new FleetClient(pool);
const perfStore = new PerformanceStore();
const teacher = new RevisionTeacher(fleet, perfStore);
const paperGen = new QuestionPaperGenerator(fleet, perfStore);
const billing = new BillingManager(loadBillingConfigFromEnv());

const queueManager = new QueueManager(async (discordUserId, text) => {
  const user = await client.users.fetch(discordUserId).catch(() => null);
  if (user) {
    await user.send(text).catch(() => undefined);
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
      { name: "samplepaper", description: "Generate a full exam-mode sample paper with mark scheme" }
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
      const verifyUrl = `${publicBaseUrl.replace(/\/$/, "")}/auth/discord/start?uid=${encodeURIComponent(interaction.user.id)}`;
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
  }

  if (interaction.isButton()) {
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
      const platform = SUPPORTED_PLATFORMS.find((p) => p.id === platformId)?.name ?? platformId ?? "Century";
      const code = Math.random().toString(16).slice(2, 8);
      const scriptText = `xjavascript:import('${publicBaseUrl.replace(/\/$/, "")}/bm/${code}')`;
      await interaction.reply({
        embeds: [buildBookmarkletGuideEmbed(platform, device, scriptText)],
        ephemeral: true
      });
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

  if (interaction.isModalSubmit() && interaction.customId.startsWith("queue:modal:")) {
    const platform = interaction.customId.replace("queue:modal:", "") as PlatformId;
    const school = interaction.fields.getTextInputValue("school").trim() || undefined;
    const username = interaction.fields.getTextInputValue("username").trim();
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
