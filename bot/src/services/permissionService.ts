import { GuildMember, PermissionFlagsBits } from 'discord.js';
import { ConfigManager, isValidSnowflake } from '../config/configManager';

export type AccessLevel = 'player' | 'staff' | 'admin';

export class PermissionService {
  constructor(private readonly configManager: ConfigManager) {}

  isAdmin(member: GuildMember): boolean {
    // Guild owner is always treated as administrator
    if (member.guild.ownerId === member.id) {
      return true;
    }
    const adminRoles = this.configManager.config.permissions.adminRoles.filter(isValidSnowflake);
    if (adminRoles.some((roleId) => member.roles.cache.has(roleId))) {
      return true;
    }
    // Fallback if adminRoles haven't been filled yet during initial bootstrap
    if (adminRoles.length === 0 && member.permissions.has(PermissionFlagsBits.Administrator)) {
      return true;
    }
    return false;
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
