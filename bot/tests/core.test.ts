import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { botConfigSchema, ConfigManager } from '../src/config/configManager';
import { LocaleManager } from '../src/config/locale';
import {
  computeEscalatedTimeoutSeconds,
  evaluateLinksViolation,
  findMatchedBadWord,
} from '../src/services/antispamService';
import { parsePhishingJsonPayload } from '../src/services/phishingService';
import { RoleSyncQueue } from '../src/services/roleQueue';
import {
  computeDesiredMemberState,
  computeTargetRoles,
  formatMemberNickname,
  resolveEffectiveGroups,
} from '../src/services/syncLogic';
import { formatDurationUk, parseTimeoutDurationSeconds } from '../src/utils/duration';
import { pluralUk, slugifyChannelPart } from '../src/utils/ukrainian';
import {
  domainMatches,
  domainMatchesSet,
  extractDiscordInviteCodes,
  extractLinks,
} from '../src/utils/urlExtractor';

test('pluralUk handles Ukrainian plural rules accurately', () => {
  assert.equal(pluralUk(0, 'гравець', 'гравці', 'гравців'), 'гравців');
  assert.equal(pluralUk(1, 'гравець', 'гравці', 'гравців'), 'гравець');
  assert.equal(pluralUk(2, 'гравець', 'гравці', 'гравців'), 'гравці');
  assert.equal(pluralUk(4, 'гравець', 'гравці', 'гравців'), 'гравці');
  assert.equal(pluralUk(5, 'гравець', 'гравці', 'гравців'), 'гравців');
  assert.equal(pluralUk(11, 'гравець', 'гравці', 'гравців'), 'гравців');
  assert.equal(pluralUk(14, 'гравець', 'гравці', 'гравців'), 'гравців');
  assert.equal(pluralUk(21, 'гравець', 'гравці', 'гравців'), 'гравець');
  assert.equal(pluralUk(42, 'гравець', 'гравці', 'гравців'), 'гравці');
});

test('slugifyChannelPart keeps Ukrainian/Latin chars and formats cleanly', () => {
  assert.equal(slugifyChannelPart('AriSnowie_97!'), 'arisnowie-97');
  assert.equal(slugifyChannelPart('Гравець 01'), 'гравець-01');
  assert.equal(slugifyChannelPart('***'), 'user');
});

test('duration parsing and Ukrainian formatting', () => {
  assert.equal(parseTimeoutDurationSeconds('10m'), 600);
  assert.equal(parseTimeoutDurationSeconds('1h'), 3600);
  assert.equal(parseTimeoutDurationSeconds('1h30m'), 5400);
  assert.equal(parseTimeoutDurationSeconds('15хв'), 900);
  assert.equal(parseTimeoutDurationSeconds('2д'), 172800);
  assert.equal(parseTimeoutDurationSeconds('5s'), null); // below 10s min
  assert.equal(parseTimeoutDurationSeconds('30d'), null); // above 28d Discord limit
  assert.equal(parseTimeoutDurationSeconds('abc'), null);

  assert.equal(formatDurationUk(600), '10 хвилин');
  assert.equal(formatDurationUk(3600), '1 година');
  assert.equal(formatDurationUk(5400), '1 година 30 хвилин');
});

test('URL, invite extraction, and domain matching', () => {
  const links = extractLinks('Check https://www.YouTube.com/watch?v=123 and evil.scam-nitro.xyz/free');
  assert.equal(links.length, 2);
  assert.equal(links[0].domain, 'www.youtube.com');
  assert.equal(links[1].domain, 'evil.scam-nitro.xyz');

  assert.equal(domainMatches('www.youtube.com', 'youtube.com'), true);
  assert.equal(domainMatches('notyoutube.com', 'youtube.com'), false);

  const phishingSet = new Set(['scam-nitro.xyz', 'bad.link']);
  assert.equal(domainMatchesSet('sub.scam-nitro.xyz', phishingSet), true);
  assert.equal(domainMatchesSet('good-scam-nitro.xyz', phishingSet), false);

  const invites = extractDiscordInviteCodes('Join discord.gg/OBLIVION and https://discord.com/invite/AbC-123!');
  assert.deepEqual(invites, ['OBLIVION', 'AbC-123']);
});

test('phishing payload parser supports both discord-phishing-links and anti-scam-database schemas', () => {
  const fromNikolai = parsePhishingJsonPayload({ domains: ['free-nitro.ru', 'scam.xyz'] });
  assert.deepEqual(fromNikolai, ['free-nitro.ru', 'scam.xyz']);

  const fromAndre = parsePhishingJsonPayload([
    { domain: 'phish-one.com', affected_platforms: ['discord'] },
    { domain: 'phish-two.net', affected_platforms: ['steam'] },
  ]);
  assert.deepEqual(fromAndre, ['phish-one.com', 'phish-two.net']);
});

test('antispam bad words handles homoglyphs and prefix wildcards', () => {
  const words = ['спам*', 'заборонено'];
  assert.equal(findMatchedBadWord('це cпaмepський текст', words), 'спам*');
  assert.equal(findMatchedBadWord('тут зaб0р0нен0 писати', words), 'заборонено');
  assert.equal(findMatchedBadWord('нормальне повідомлення', words), null);
});

test('antispam links blacklist/whitelist modes and timeout escalation', () => {
  const cfg = botConfigSchema.parse({
    antispam: {
      links: {
        mode: 'whitelist',
        whitelistedDomains: ['youtube.com', 'modrinth.com'],
        blacklistedDomains: ['blocked.example'],
      },
    },
  });

  assert.equal(
    evaluateLinksViolation('https://www.youtube.com/watch?v=1', cfg, () => false),
    null
  );
  assert.deepEqual(
    evaluateLinksViolation('https://random-site.com/page', cfg, () => false),
    { rule: 'whitelist', detail: 'random-site.com' }
  );
  assert.deepEqual(
    evaluateLinksViolation('https://sub.phish.xyz/claim', cfg, (d) => d.endsWith('phish.xyz')),
    { rule: 'phishing', detail: 'sub.phish.xyz' }
  );

  assert.equal(computeEscalatedTimeoutSeconds(0, [10, 60]), 600);
  assert.equal(computeEscalatedTimeoutSeconds(1, [10, 60]), 3600);
  assert.equal(computeEscalatedTimeoutSeconds(5, [10, 60]), 3600);
});

test('role sync uses LuckPerms weight first, config weight as fallback, supports highest & all modes', () => {
  const baseConfig = botConfigSchema.parse({
    roleSync: {
      enabled: true,
      linkedRole: '111111111111111111',
      mode: 'highest',
      groups: {
        vip: { weight: 50, role: '222222222222222222', name: 'VIP' },
        twilight: { weight: 60, role: '333333333333333333', name: 'Twilight' },
        default: { weight: 1, role: '444444444444444444', name: 'Гравець' },
      },
    },
    nickSync: {
      enabled: true,
      format: '[{privilege}] {mc_nick}',
    },
    statusRoles: {
      enabled: true,
      playingRoleId: '555555555555555555',
      servers: {
        origin: { roleId: '666666666666666666', displayName: 'ORIGIN' },
      },
    },
  });

  // LP overrides vip weight to 99 (> twilight's 60) -> vip wins in highest mode
  const resolved = resolveEffectiveGroups(
    [
      { name: 'vip', weight: 99 },
      { name: 'twilight', weight: null },
      { name: 'default', weight: 1 },
    ],
    'vip',
    baseConfig
  );
  assert.equal(resolved.highestGroup?.groupKey, 'vip');
  assert.deepEqual(Array.from(resolved.desiredGroupRoleIds), ['222222222222222222']);

  const desired = computeDesiredMemberState(
    {
      discordId: '999999999999999999',
      mcUuid: '00000000-0000-0000-0000-000000000001',
      mcName: 'VeryLongMinecraftPlayerNickname12345',
      linkedAt: new Date(),
      linkedBy: 'self',
      primaryGroup: 'twilight',
      groups: [
        { name: 'twilight', weight: 60 },
        { name: 'vip', weight: 50 },
      ],
      currentServer: 'ORIGIN',
    },
    baseConfig
  );

  assert.equal(desired.desiredManagedRoles.has('111111111111111111'), true); // linkedRole
  assert.equal(desired.desiredManagedRoles.has('333333333333333333'), true); // twilight
  assert.equal(desired.desiredManagedRoles.has('222222222222222222'), false); // not vip in highest mode
  assert.equal(desired.desiredManagedRoles.has('555555555555555555'), true); // playingRoleId
  assert.equal(desired.desiredManagedRoles.has('666666666666666666'), true); // ORIGIN
  assert.equal(desired.desiredNick?.length, 32);

  // Unmanaged roles (e.g. manual staff role 777...) MUST be preserved verbatim
  const managed = new Set([
    '111111111111111111',
    '222222222222222222',
    '333333333333333333',
    '444444444444444444',
    '555555555555555555',
    '666666666666666666',
  ]);
  const diff = computeTargetRoles(
    ['777777777777777777', '222222222222222222', '888888888888888888'],
    managed,
    desired.desiredManagedRoles,
    '888888888888888888'
  );
  assert.equal(diff.targetRoleIds.includes('777777777777777777'), true);
  assert.deepEqual(diff.removed, ['222222222222222222']);
  assert.equal(diff.added.includes('333333333333333333'), true);
  assert.equal(formatMemberNickname('{mc_nick}', 'Steve', 'Гравець'), 'Steve');
});

test('shipped config.yml and locales/uk.json load and validate cleanly', () => {
  const botRoot = path.resolve(__dirname, '..');
  const cm = new ConfigManager(path.join(botRoot, 'config.yml'));
  assert.equal(cm.config.linking.codeLength, 6);
  assert.equal(cm.config.linking.codeTtlMinutes, 5);
  assert.equal(cm.config.antispam.flood.maxMessages, 5);
  assert.equal(cm.config.antispam.flood.windowSeconds, 5);
  assert.equal(cm.config.antispam.duplicates.maxConsecutive, 3);
  assert.equal(cm.config.antispam.mentions.maxMentions, 5);
  assert.deepEqual(cm.config.antispam.timeoutStepsMinutes, [10, 60]);
  assert.equal(cm.config.antispam.links.whitelistedDomains.includes('modrinth.com'), true);
  assert.equal('origin' in cm.config.statusRoles.servers, true);
  assert.equal('void' in cm.config.statusRoles.servers, true);
  assert.equal('hub' in cm.config.statusRoles.servers, true);

  const locale = new LocaleManager(path.join(botRoot, 'locales', 'uk.json'));
  assert.equal(
    locale.t('presence.playing', { count: 42, playersWord: 'гравці' }),
    'Грає: 42 гравці на OBLIVION'
  );
  assert.equal(locale.t('tickets.panelButton'), 'Створити тікет');
});

test('RoleSyncQueue coalesces rapid updates for the same member', async () => {
  const queue = new RoleSyncQueue({ concurrency: 1, minDelayMs: 10, maxRetries: 1 });
  const executed: string[] = [];

  // Occupy slot with member A so member B queues up multiple times before running
  const pA = queue.enqueue('memberA', async () => {
    await new Promise((r) => setTimeout(r, 30));
    executed.push('A');
    return 'A';
  });

  const pB1 = queue.enqueue('memberB', async () => {
    executed.push('B1');
    return 'B1';
  });
  const pB2 = queue.enqueue('memberB', async () => {
    executed.push('B2');
    return 'B2';
  });
  const pB3 = queue.enqueue('memberB', async () => {
    executed.push('B3');
    return 'B3';
  });

  const [resA, resB1, resB2, resB3] = await Promise.all([pA, pB1, pB2, pB3]);
  assert.equal(resA, 'A');
  assert.equal(resB1, 'B3');
  assert.equal(resB2, 'B3');
  assert.equal(resB3, 'B3');
  assert.deepEqual(executed, ['A', 'B3']);
});
