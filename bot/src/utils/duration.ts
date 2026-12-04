import { pluralUk } from './ukrainian';

const MAX_TIMEOUT_SECONDS = 28 * 24 * 3600; // Discord's 28-day timeout limit
const MIN_TIMEOUT_SECONDS = 10;

const UNIT_MAP: Record<string, number> = {
  s: 1,
  sec: 1,
  с: 1,
  сек: 1,
  m: 60,
  min: 60,
  м: 60,
  мин: 60,
  хв: 60,
  h: 3600,
  hr: 3600,
  г: 3600,
  год: 3600,
  ч: 3600,
  d: 86400,
  day: 86400,
  д: 86400,
  дн: 86400,
};

/**
 * Parses human duration expressions like "10m", "1h30m", "2d", "30s", "15хв", "2год".
 * Returns duration in seconds, or null if invalid or outside Discord timeout bounds.
 */
export function parseTimeoutDurationSeconds(input: string): number | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;

  // Bare integer defaults to minutes (e.g. "10" -> 10m)
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed) * 60;
    return sec >= MIN_TIMEOUT_SECONDS && sec <= MAX_TIMEOUT_SECONDS ? sec : null;
  }

  const tokenRegex = /(\d+)\s*([a-zа-яіїєґ]+)/gi;
  let matchedLength = 0;
  let totalSeconds = 0;
  let match: RegExpExecArray | null;

  const compact = trimmed.replace(/\s+/g, '');
  while ((match = tokenRegex.exec(compact)) !== null) {
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const multiplier = UNIT_MAP[unit];
    if (!multiplier || !Number.isFinite(amount) || amount <= 0) {
      return null;
    }
    totalSeconds += amount * multiplier;
    matchedLength += match[0].length;
  }

  if (matchedLength !== compact.length || totalSeconds < MIN_TIMEOUT_SECONDS || totalSeconds > MAX_TIMEOUT_SECONDS) {
    return null;
  }

  return totalSeconds;
}

/**
 * Formats seconds into readable Ukrainian text (e.g. "10 хв.", "1 год. 30 хв.", "2 дн.").
 */
export function formatDurationUk(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${pluralUk(days, 'день', 'дні', 'днів')}`);
  if (hours > 0) parts.push(`${hours} ${pluralUk(hours, 'година', 'години', 'годин')}`);
  if (minutes > 0) parts.push(`${minutes} ${pluralUk(minutes, 'хвилина', 'хвилини', 'хвилин')}`);
  if (seconds > 0 && parts.length === 0) {
    parts.push(`${seconds} ${pluralUk(seconds, 'секунда', 'секунди', 'секунд')}`);
  }
  return parts.join(' ') || '0 секунд';
}
