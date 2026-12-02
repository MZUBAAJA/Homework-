import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} from "discord.js";

/**
 * Easily editable Support Ticket configuration.
 * Any contributor or AI tool can modify categories, rules, or styles here.
 */
export interface TicketCategory {
  id: string;
  label: string;
  style: ButtonStyle;
  row: 1 | 2 | 3;
}

export const TICKET_PANEL_CONFIG = {
  titleSuffix: "Rapid Support",
  color: 0x5865f2,
  rules: [
    "describe your question in detail",
    "be polite and respectful",
    "support will assist you asap"
  ],
  footerNote: "slower support expected overnight",
  categories: [
    { id: "ticket:general", label: "General Question", style: ButtonStyle.Secondary, row: 1 },
    { id: "ticket:bug", label: "Bug Report", style: ButtonStyle.Secondary, row: 1 },
    { id: "ticket:freetrial", label: "Free Trial", style: ButtonStyle.Secondary, row: 1 },
    { id: "ticket:premium", label: "Premium Verification", style: ButtonStyle.Primary, row: 2 },
    { id: "ticket:addon", label: "Add-on Purchase", style: ButtonStyle.Primary, row: 2 },
    { id: "ticket:transfer", label: "Transfer Premium", style: ButtonStyle.Secondary, row: 3 }
  ] satisfies TicketCategory[]
};

export function buildTicketPanel(opts?: { brandName?: string; bannerUrl?: string }) {
  const brand = opts?.brandName ?? "OpenStudy";
  const rulesText = TICKET_PANEL_CONFIG.rules.map((r) => `- ${r}`).join("\n");

  const embed = new EmbedBuilder()
    .setTitle(`${brand} ${TICKET_PANEL_CONFIG.titleSuffix}`)
    .setColor(TICKET_PANEL_CONFIG.color)
    .setDescription(`**ticket rules**\n${rulesText}\n\n*${TICKET_PANEL_CONFIG.footerNote}*`);

  if (opts?.bannerUrl) {
    embed.setImage(opts.bannerUrl);
  }

  const rows: ActionRowBuilder<ButtonBuilder>[] = ([1, 2, 3] as const).map((rowNum) => {
    const btns = TICKET_PANEL_CONFIG.categories
      .filter((c) => c.row === rowNum)
      .map((c) =>
        new ButtonBuilder()
          .setCustomId(c.id)
          .setLabel(c.label)
          .setStyle(c.style)
      );
    return new ActionRowBuilder<ButtonBuilder>().addComponents(...btns);
  });

  return { embeds: [embed], components: rows };
}
