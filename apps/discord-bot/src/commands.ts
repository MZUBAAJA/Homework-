import { ChannelType, type Message } from "discord.js";
import {
  GuildConfigStore,
  isAdmin,
  isOwner,
  isStaff,
  type MemberPermissionContext
} from "./guildConfig.js";
import {
  buildFaqEmbed,
  buildHistoryPanel,
  buildLeaveReviewPanel,
  buildPremiumPanel,
  buildQueuePanel,
  buildRevisionPanel,
  buildWelcomePanel,
  type PanelBrandOptions
} from "./panels.js";
import type { BillingManager } from "@openstudy/api/src/billing.js";
import type { QueueManager } from "./queueManager.js";
import { buildTicketPanel } from "./ticketPanel.js";

function extractId(mentionOrId: string | undefined): string | null {
  if (!mentionOrId) return null;
  const m = mentionOrId.match(/\d{15,22}/);
  return m ? m[0] : null;
}

export async function handlePrefixCommand(
  message: Message,
  store: GuildConfigStore,
  brandOpts: PanelBrandOptions = {},
  extra?: {
    queueManager?: QueueManager;
    publicBaseUrl?: string;
    billing?: BillingManager;
    onPersist?: () => Promise<void>;
  }
): Promise<boolean> {
  if (message.author.bot || !message.guild || !message.member) return false;
  const isBang = message.content.startsWith("!");
  const isQuestion = message.content.startsWith("?");
  if (!isBang && !isQuestion) return false;

  const [rawCmd, ...args] = message.content.slice(1).trim().split(/\s+/);
  const cmd = (rawCmd ?? "").toLowerCase();
  const validCmds = new Set([
    "adminrole",
    "staffrole",
    "premiumrole",
    "genkey",
    "review",
    "faq",
    "queue",
    "revision",
    "premium",
    "ticket",
    "history",
    "login",
    "freetrial"
  ]);
  if (!validCmds.has(cmd)) return false;

  const cfg = store.get(message.guild.id);
  const permCtx: MemberPermissionContext = {
    userId: message.author.id,
    guildOwnerId: message.guild.ownerId,
    roleIds: [...message.member.roles.cache.keys()],
    hasDiscordAdminPerm: message.member.permissions.has("Administrator")
  };

  if (cmd === "login") {
    await message.reply(buildWelcomePanel(brandOpts));
    return true;
  }

  if (cmd === "freetrial") {
    const baseUrl = (extra?.publicBaseUrl ?? "http://localhost:3000").replace(/\/$/, "");
    const verifyUrl = `${baseUrl}/auth/discord/start?uid=${encodeURIComponent(message.author.id)}`;
    await message.reply(
      `Verify via Discord OAuth on your home Wi-Fi or mobile data (VPNs are blocked) to unlock your **14-day free trial**:\n${verifyUrl}`
    );
    return true;
  }

  if (cmd === "adminrole") {
    if (!isOwner(permCtx)) {
      await message.reply("Only the server owner can set the admin role.");
      return true;
    }
    const roleId = extractId(args[0]);
    if (!roleId) {
      await message.reply("Usage: `!adminrole @role`");
      return true;
    }
    store.update(message.guild.id, { adminRoleId: roleId });
    await message.reply(`Admin role set to <@&${roleId}>.`);
    return true;
  }

  if (cmd === "staffrole") {
    if (!isAdmin(permCtx, cfg)) {
      await message.reply("Only the server owner or an admin can set the staff role.");
      return true;
    }
    const roleId = extractId(args[0]);
    if (!roleId) {
      await message.reply("Usage: `!staffrole @role`");
      return true;
    }
    store.update(message.guild.id, { staffRoleId: roleId });
    await message.reply(`Staff role set to <@&${roleId}>.`);
    return true;
  }

  if (cmd === "genkey") {
    if (!isAdmin(permCtx, cfg)) {
      await message.reply("Only an admin or the server owner can generate licence keys.");
      return true;
    }
    if (!extra?.billing) {
      await message.reply("Billing manager is not attached.");
      return true;
    }
    const key = extra.billing.generateLicenceKey();
    await extra.onPersist?.().catch(() => undefined);
    await message.author.send(`Generated single-use Premium Licence Key: \`${key}\``).catch(() => undefined);
    await message.reply("Generated a 128-bit licence key and sent it to your DMs.");
    return true;
  }

  if (cmd === "premiumrole") {
    if (!isAdmin(permCtx, cfg)) {
      await message.reply("Only the server owner or an admin can set the premium role.");
      return true;
    }
    const roleId = extractId(args[0]);
    if (!roleId) {
      await message.reply("Usage: `!premiumrole @role`");
      return true;
    }
    store.update(message.guild.id, { premiumRoleId: roleId });
    await message.reply(`Premium role set to <@&${roleId}>.`);
    return true;
  }

  if (!isStaff(permCtx, cfg)) {
    await message.reply("You need the staff or admin role to run this command.");
    return true;
  }

  if (cmd === "history") {
    const targetUserId = extractId(args[0]) ?? message.author.id;
    const jobs = extra?.queueManager?.getUserJobs(targetUserId) ?? [];
    const entries = jobs.map((j) => ({
      platform: j.platform,
      taskName: `${j.pacingMode} (${j.status})`,
      dateLabel: new Date(j.createdAt).toUTCString()
    }));
    await message.reply(buildLeaveReviewPanel(brandOpts.faqUrl?.replace(/\/faq$/, "/reviews")));
    await message.reply(buildHistoryPanel(targetUserId, entries, 1, 1));
    return true;
  }

  const targetChannelId = extractId(args[0]) ?? message.channel.id;
  const targetChannel = await message.guild.channels.fetch(targetChannelId).catch(() => null);
  if (
    !targetChannel ||
    (targetChannel.type !== ChannelType.GuildText && targetChannel.type !== ChannelType.GuildAnnouncement)
  ) {
    await message.reply(`Usage: \`!${cmd} #channel\``);
    return true;
  }

  if (cmd === "review") {
    store.update(message.guild.id, { reviewChannelId: targetChannel.id });
    await targetChannel.send("Reviews channel configured. Students can drop reviews here.");
    await message.reply(`Review channel set to <#${targetChannel.id}>.`);
    return true;
  }

  if (cmd === "faq") {
    store.update(message.guild.id, { faqChannelId: targetChannel.id });
    await targetChannel.send({ embeds: [buildFaqEmbed(brandOpts)] });
    await message.reply(`FAQ embed sent to <#${targetChannel.id}>.`);
    return true;
  }

  if (cmd === "queue") {
    store.update(message.guild.id, { queueChannelId: targetChannel.id });
    await targetChannel.send(buildQueuePanel(brandOpts));
    await message.reply(`Queue panel sent to <#${targetChannel.id}>.`);
    return true;
  }

  if (cmd === "revision") {
    await targetChannel.send(
      buildRevisionPanel({ ...brandOpts, publicBaseUrl: extra?.publicBaseUrl })
    );
    await message.reply(`AI Revision panel sent to <#${targetChannel.id}>.`);
    return true;
  }

  if (cmd === "ticket") {
    if (!isAdmin(permCtx, cfg)) {
      await message.reply("Only an admin or the server owner can set up the support ticket panel.");
      return true;
    }
    store.update(message.guild.id, { ticketChannelId: targetChannel.id });
    await targetChannel.send(
      buildTicketPanel({
        brandName: brandOpts.brandName,
        bannerUrl: process.env.TICKET_BANNER_URL || undefined
      })
    );
    await message.reply(`Support ticket panel sent to <#${targetChannel.id}>.`);
    return true;
  }

  if (cmd === "premium") {
    store.update(message.guild.id, { premiumChannelId: targetChannel.id });
    await targetChannel.send(buildPremiumPanel(brandOpts));
    await message.reply(`Premium panel sent to <#${targetChannel.id}>.`);
    return true;
  }

  return false;
}
