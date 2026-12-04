import { BotConfig, isValidSnowflake, RoleGroupConfig } from '../config/configManager';
import { FullPlayerSyncSnapshot, LuckPermsGroupEntry } from '../database/repositories/linkRepo';

export interface ResolvedGroupMatch {
  groupKey: string;
  effectiveWeight: number;
  config: RoleGroupConfig;
}

export interface DesiredMemberState {
  desiredManagedRoles: Set<string>;
  desiredNick: string | null | undefined; // undefined = do not touch, null = clear nick, string = set nick
  highestGroup: ResolvedGroupMatch | null;
  matchedGroups: ResolvedGroupMatch[];
}

export interface RoleDiffResult {
  targetRoleIds: string[];
  added: string[];
  removed: string[];
  changed: boolean;
}

/**
 * Resolves a linked player's LuckPerms groups against config.roleSync.groups.
 * Per specification: LuckPerms weight is primary; config weight is fallback.
 */
export function resolveEffectiveGroups(
  groups: LuckPermsGroupEntry[],
  primaryGroup: string,
  config: BotConfig
): {
  highestGroup: ResolvedGroupMatch | null;
  matchedGroups: ResolvedGroupMatch[];
  desiredGroupRoleIds: Set<string>;
} {
  const lpMap = new Map<string, number | null>();
  for (const g of groups) {
    const key = g.name.toLowerCase();
    const prev = lpMap.get(key);
    if (prev === undefined || (prev === null && g.weight !== null)) {
      lpMap.set(key, g.weight);
    }
  }

  // Ensure primaryGroup is included even if groups_json was empty
  const primaryKey = (primaryGroup || 'default').toLowerCase();
  if (!lpMap.has(primaryKey)) {
    lpMap.set(primaryKey, null);
  }
  // Every player implicitly inherits 'default' if no other configured group matched
  if (lpMap.size === 0) {
    lpMap.set('default', null);
  }

  const matchedGroups: ResolvedGroupMatch[] = [];
  for (const [groupKey, lpWeight] of lpMap.entries()) {
    const groupCfg = config.roleSync.groups[groupKey];
    if (!groupCfg) continue;
    const effectiveWeight = lpWeight !== null ? lpWeight : groupCfg.weight;
    matchedGroups.push({
      groupKey,
      effectiveWeight,
      config: groupCfg,
    });
  }

  // Fallback to 'default' config entry if player has groups none of which are mapped
  if (matchedGroups.length === 0 && config.roleSync.groups['default']) {
    const def = config.roleSync.groups['default'];
    matchedGroups.push({
      groupKey: 'default',
      effectiveWeight: def.weight,
      config: def,
    });
  }

  matchedGroups.sort((a, b) => b.effectiveWeight - a.effectiveWeight);

  const highestGroup = matchedGroups[0] ?? null;
  const desiredGroupRoleIds = new Set<string>();

  if (config.roleSync.enabled) {
    if (config.roleSync.mode === 'highest') {
      // Pick the highest-weight matched group that has a configured valid Discord role ID
      const topWithRole = matchedGroups.find((g) => isValidSnowflake(g.config.role));
      if (topWithRole && isValidSnowflake(topWithRole.config.role)) {
        desiredGroupRoleIds.add(topWithRole.config.role);
      }
    } else {
      for (const match of matchedGroups) {
        if (isValidSnowflake(match.config.role)) {
          desiredGroupRoleIds.add(match.config.role);
        }
      }
    }
  }

  return { highestGroup, matchedGroups, desiredGroupRoleIds };
}

/**
 * Formats the Discord nickname for a linked player according to nickSync.format,
 * enforcing Discord's 32-character maximum nickname length.
 */
export function formatMemberNickname(
  format: string,
  mcNick: string,
  privilegeName: string
): string {
  const rendered = format
    .replace(/\{mc_nick\}/gi, mcNick)
    .replace(/\{privilege\}/gi, privilegeName)
    .replace(/\{group_name\}/gi, privilegeName)
    .trim();

  const effective = rendered.length > 0 ? rendered : mcNick;
  return effective.slice(0, 32);
}

/**
 * Computes the complete desired Discord roles (within managedRoleIds) and nickname
 * for a member given their current database sync snapshot (or null if unlinked).
 */
export function computeDesiredMemberState(
  snapshot: FullPlayerSyncSnapshot | null,
  config: BotConfig
): DesiredMemberState {
  const desiredManagedRoles = new Set<string>();

  if (!snapshot) {
    return {
      desiredManagedRoles,
      desiredNick: config.nickSync.enabled && config.nickSync.resetOnUnlink ? null : undefined,
      highestGroup: null,
      matchedGroups: [],
    };
  }

  const { highestGroup, matchedGroups, desiredGroupRoleIds } = resolveEffectiveGroups(
    snapshot.groups,
    snapshot.primaryGroup,
    config
  );

  if (config.roleSync.enabled) {
    if (isValidSnowflake(config.roleSync.linkedRole)) {
      desiredManagedRoles.add(config.roleSync.linkedRole);
    }
    for (const roleId of desiredGroupRoleIds) {
      desiredManagedRoles.add(roleId);
    }
  }

  if (config.statusRoles.enabled && snapshot.currentServer) {
    if (isValidSnowflake(config.statusRoles.playingRoleId)) {
      desiredManagedRoles.add(config.statusRoles.playingRoleId);
    }
    const serverKey = snapshot.currentServer.toLowerCase();
    const serverCfg = config.statusRoles.servers[serverKey];
    if (serverCfg && isValidSnowflake(serverCfg.roleId)) {
      desiredManagedRoles.add(serverCfg.roleId);
    }
  }

  let desiredNick: string | undefined = undefined;
  if (config.nickSync.enabled) {
    const privilegeName = highestGroup?.config.name ?? config.roleSync.groups['default']?.name ?? 'Гравець';
    desiredNick = formatMemberNickname(config.nickSync.format, snapshot.mcName, privilegeName);
  }

  return {
    desiredManagedRoles,
    desiredNick,
    highestGroup,
    matchedGroups,
  };
}

/**
 * Computes the exact role ID array to send to Discord while leaving all unmanaged
 * roles strictly untouched.
 */
export function computeTargetRoles(
  currentRoleIds: Iterable<string>,
  managedRoleIds: ReadonlySet<string>,
  desiredManagedRoles: ReadonlySet<string>,
  guildEveryoneRoleId: string
): RoleDiffResult {
  const currentSet = new Set<string>();
  for (const id of currentRoleIds) {
    if (id !== guildEveryoneRoleId) {
      currentSet.add(id);
    }
  }

  const targetSet = new Set<string>();
  // Preserve every unmanaged role verbatim
  for (const id of currentSet) {
    if (!managedRoleIds.has(id)) {
      targetSet.add(id);
    }
  }
  // Apply desired managed roles
  for (const id of desiredManagedRoles) {
    if (id !== guildEveryoneRoleId) {
      targetSet.add(id);
    }
  }

  const added: string[] = [];
  const removed: string[] = [];

  for (const id of targetSet) {
    if (!currentSet.has(id)) {
      added.push(id);
    }
  }
  for (const id of currentSet) {
    if (!targetSet.has(id)) {
      removed.push(id);
    }
  }

  return {
    targetRoleIds: Array.from(targetSet),
    added,
    removed,
    changed: added.length > 0 || removed.length > 0,
  };
}
