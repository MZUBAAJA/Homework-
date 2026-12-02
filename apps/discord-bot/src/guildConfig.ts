import fs from "node:fs";
import path from "node:path";
import type { GuildConfig } from "@openstudy/core";

export interface MemberPermissionContext {
  userId: string;
  guildOwnerId: string;
  roleIds: string[];
  hasDiscordAdminPerm?: boolean;
}

export class GuildConfigStore {
  private readonly configs = new Map<string, GuildConfig>();

  constructor(private readonly filePath?: string) {
    if (this.filePath && fs.existsSync(this.filePath)) {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, GuildConfig>;
      for (const [k, v] of Object.entries(parsed)) {
        this.configs.set(k, v);
      }
    }
  }

  get(guildId: string): GuildConfig {
    return this.configs.get(guildId) ?? { guildId };
  }

  update(guildId: string, patch: Partial<Omit<GuildConfig, "guildId">>): GuildConfig {
    const next: GuildConfig = { ...this.get(guildId), ...patch, guildId };
    this.configs.set(guildId, next);
    this.persist();
    return next;
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const obj: Record<string, GuildConfig> = {};
    for (const [k, v] of this.configs.entries()) obj[k] = v;
    fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), "utf8");
  }
}

export function isOwner(ctx: MemberPermissionContext): boolean {
  return ctx.userId === ctx.guildOwnerId;
}

export function isAdmin(ctx: MemberPermissionContext, cfg: GuildConfig): boolean {
  if (isOwner(ctx) || ctx.hasDiscordAdminPerm) return true;
  return Boolean(cfg.adminRoleId && ctx.roleIds.includes(cfg.adminRoleId));
}

export function isStaff(ctx: MemberPermissionContext, cfg: GuildConfig): boolean {
  if (isAdmin(ctx, cfg)) return true;
  return Boolean(cfg.staffRoleId && ctx.roleIds.includes(cfg.staffRoleId));
}
