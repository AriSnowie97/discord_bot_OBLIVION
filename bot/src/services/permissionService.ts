import { GuildMember, PermissionFlagsBits } from 'discord.js';
import { ConfigManager, isValidSnowflake } from '../config/configManager';

export type AccessLevel = 'player' | 'staff' | 'admin';

export class PermissionService {
  private readonly botOwnerIds = new Set<string>();

  constructor(private readonly configManager: ConfigManager) {}

  /** Discord application owner(s) (the person/team that owns the bot in Developer Portal) are always admins. */
  setBotOwnerIds(ids: Iterable<string>): void {
    this.botOwnerIds.clear();
    for (const id of ids) this.botOwnerIds.add(id);
  }

  isAdmin(member: GuildMember): boolean {
    if (this.botOwnerIds.has(member.id)) {
      return true;
    }
    if (this.configManager.config.permissions.adminUsers.includes(member.id)) {
      return true;
    }
    // Guild owner is always treated as administrator
    if (member.guild.ownerId === member.id) {
      return true;
    }
    const adminRoles = this.configManager.config.permissions.adminRoles.filter(isValidSnowflake);
    if (adminRoles.some((roleId) => member.roles.cache.has(roleId))) {
      return true;
    }
    // Members with Discord's Administrator permission are always treated as bot admins
    return member.permissions.has(PermissionFlagsBits.Administrator);
  }

  isStaff(member: GuildMember): boolean {
    if (this.isAdmin(member)) {
      return true;
    }
    const staffRoles = this.configManager.config.permissions.staffRoles.filter(isValidSnowflake);
    return staffRoles.some((roleId) => member.roles.cache.has(roleId));
  }

  hasAccess(member: GuildMember, required: AccessLevel): boolean {
    switch (required) {
      case 'player':
        return true;
      case 'staff':
        return this.isStaff(member);
      case 'admin':
        return this.isAdmin(member);
    }
  }

  getAllStaffRoleIds(): string[] {
    const cfg = this.configManager.config;
    const set = new Set<string>();
    for (const id of [
      ...cfg.permissions.adminRoles,
      ...cfg.permissions.staffRoles,
      ...cfg.tickets.extraStaffRoles,
    ]) {
      if (isValidSnowflake(id)) {
        set.add(id);
      }
    }
    return Array.from(set);
  }
}
