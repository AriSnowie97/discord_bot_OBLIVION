import { domainToASCII } from 'url';

const URL_REGEX =
  /\b((?:https?:\/\/|www\.)[^\s<>()[\]{}"']+|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|gg|ru|ua|xyz|io|me|tv|co|info|biz|site|online|shop|club|app|dev|gift|nitro|store|top|click|link|cc|pw|tk|ml|ga|cf|gq|pro|vip|fun|live|uk|de|pl|eu|su|be|ly|gl|to|ai|wiki|fm|ws|sh|ch)(?:\/[^\s<>()[\]{}"']*)?)/gi;

const DISCORD_INVITE_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:(?:ptb\.|canary\.)?discord(?:app)?\.com\/invite\/|discord\.gg\/|dsc\.gg\/|discord\.me\/|invite\.gg\/)([a-zA-Z0-9-]{2,64})/gi;

export function normalizeDomain(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  // Strip port if any
  const colonIdx = host.indexOf(':');
  if (colonIdx !== -1) {
    host = host.slice(0, colonIdx);
  }
  // Strip trailing dots
  host = host.replace(/\.+$/g, '');
  // Convert IDN/unicode domains to ASCII punycode
  const ascii = domainToASCII(host);
  return (ascii || host).toLowerCase();
}

export interface ExtractedLink {
  raw: string;
  domain: string;
}

export function extractLinks(text: string): ExtractedLink[] {
  const results: ExtractedLink[] = [];
  const seen = new Set<string>();
  URL_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = URL_REGEX.exec(text)) !== null) {
    const raw = match[1].replace(/[.,!?;:)'"]+$/, '');
    const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(withProtocol);
      const domain = normalizeDomain(parsed.hostname);
      if (domain && domain.includes('.') && !seen.has(`${domain}|${raw}`)) {
        seen.add(`${domain}|${raw}`);
        results.push({ raw, domain });
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return results;
}

export function extractDiscordInviteCodes(text: string): string[] {
  const codes = new Set<string>();
  DISCORD_INVITE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = DISCORD_INVITE_REGEX.exec(text)) !== null) {
    const code = match[1]?.trim();
    if (code) {
      codes.add(code);
    }
  }
  return Array.from(codes);
}

/**
 * Checks whether `domain` equals `entry` or is a subdomain of `entry`.
 * Example: domainMatches("www.youtube.com", "youtube.com") === true
 *          domainMatches("notyoutube.com", "youtube.com") === false
 */
export function domainMatches(domain: string, entry: string): boolean {
  const normDomain = normalizeDomain(domain);
  const normEntry = normalizeDomain(entry);
  if (!normDomain || !normEntry) return false;
  return normDomain === normEntry || normDomain.endsWith(`.${normEntry}`);
}

/**
 * Checks if `domain` or any parent domain exists in a Set<string> of apex/root domains.
 * Runs in O(label_count) instead of iterating over 25,000+ domains!
 */
export function domainMatchesSet(domain: string, domainSet: ReadonlySet<string>): boolean {
  const norm = normalizeDomain(domain);
  if (!norm) return false;
  if (domainSet.has(norm)) return true;

  let idx = norm.indexOf('.');
  while (idx !== -1) {
    const parent = norm.slice(idx + 1);
    if (!parent.includes('.')) break;
    if (domainSet.has(parent)) return true;
    idx = norm.indexOf('.', idx + 1);
  }
  return false;
}
