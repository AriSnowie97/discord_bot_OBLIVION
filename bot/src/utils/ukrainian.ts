/**
 * Ukrainian plural form selector.
 * Examples:
 * - 1, 21, 101 -> one ("гравець")
 * - 2, 3, 4, 22, 42 -> few ("гравці")
 * - 0, 5..20, 25..30, 111..114 -> many ("гравців")
 */
export function pluralUk(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;

  if (mod100 >= 11 && mod100 <= 14) {
    return many;
  }
  if (mod10 === 1) {
    return one;
  }
  if (mod10 >= 2 && mod10 <= 4) {
    return few;
  }
  return many;
}

/**
 * Sanitizes a user/MC nickname into a valid Discord channel name slug while
 * preserving Cyrillic and Latin letters, digits, and hyphens.
 */
export function slugifyChannelPart(input: string, maxLen = 30): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^a-z0-9а-яіїєґ_-]+/gi, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const fallback = cleaned.length > 0 ? cleaned : 'user';
  return fallback.slice(0, maxLen).replace(/-+$/g, '') || 'user';
}
