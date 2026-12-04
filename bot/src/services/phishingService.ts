import fs from 'fs';
import path from 'path';
import { ConfigManager } from '../config/configManager';
import { domainMatchesSet, normalizeDomain } from '../utils/urlExtractor';

interface PhishingCacheFile {
  updatedAt: string;
  domains: string[];
}

export function parsePhishingJsonPayload(data: unknown): string[] {
  const result: string[] = [];

  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === 'string') {
        const d = normalizeDomain(item);
        if (d && d.includes('.')) result.push(d);
      } else if (item && typeof item === 'object' && 'domain' in item) {
        const domainVal = (item as { domain: unknown }).domain;
        if (typeof domainVal === 'string') {
          const d = normalizeDomain(domainVal);
          if (d && d.includes('.')) result.push(d);
        }
      }
    }
    return result;
  }

  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj.domains)) {
      return parsePhishingJsonPayload(obj.domains);
    }
    // Fallback if summary.json is keyed by domain
    for (const [key, val] of Object.entries(obj)) {
      if (key.includes('.')) {
        const d = normalizeDomain(key);
        if (d) result.push(d);
      } else if (val && typeof val === 'object' && 'domain' in val) {
        const d = normalizeDomain(String((val as { domain: unknown }).domain));
        if (d && d.includes('.')) result.push(d);
      }
    }
  }

  return result;
}

export class PhishingService {
  private domains = new Set<string>();
  private refreshTimer: NodeJS.Timeout | null = null;
  private readonly cachePath: string;
  private lastUpdated: Date | null = null;

  constructor(private readonly configManager: ConfigManager, dataDir?: string) {
    const dir = dataDir ?? path.join(process.cwd(), 'data');
    this.cachePath = path.join(dir, 'phishing-cache.json');
  }

  getDomainCount(): number {
    return this.domains.size;
  }

  getLastUpdated(): Date | null {
    return this.lastUpdated;
  }

  isPhishingDomain(domain: string): boolean {
    if (this.domains.size === 0) return false;
    return domainMatchesSet(domain, this.domains);
  }

  async start(): Promise<void> {
    this.loadFromDiskCache();
    await this.refreshNow();
    this.scheduleNextRefresh();
  }

  stop(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  scheduleNextRefresh(): void {
    this.stop();
    const hours = this.configManager.config.antispam.links.phishing.refreshIntervalHours;
    this.refreshTimer = setInterval(() => {
      void this.refreshNow();
    }, hours * 60 * 60 * 1000);
  }

  async refreshNow(): Promise<number> {
    const cfg = this.configManager.config.antispam.links.phishing;
    if (!cfg.enabled) {
      this.domains.clear();
      return 0;
    }

    const collected = new Set<string>();
    let fetchedAny = false;

    // 1. nikolaischunk/discord-phishing-links (main domain list)
    const primaryList = await this.fetchDomainFeed(cfg.discordPhishingUrl, 'discord-phishing-links');
    if (primaryList) {
      fetchedAny = true;
      for (const d of primaryList) collected.add(d);
    }

    // 2. nikolaischunk/discord-phishing-links (optional suspicious list)
    if (cfg.includeSuspiciousList) {
      const suspiciousList = await this.fetchDomainFeed(
        cfg.discordSuspiciousUrl,
        'discord-phishing-links (suspicious)'
      );
      if (suspiciousList) {
        fetchedAny = true;
        for (const d of suspiciousList) collected.add(d);
      }
    }

    // 3. Andre601/anti-scam-database (jsDelivr CDN + raw GitHub fallback)
    let antiScamList = await this.fetchDomainFeed(cfg.antiScamDbUrl, 'anti-scam-database (CDN)');
    if (!antiScamList) {
      antiScamList = await this.fetchDomainFeed(
        cfg.antiScamDbFallbackUrl,
        'anti-scam-database (GitHub raw)'
      );
    }
    if (antiScamList) {
      fetchedAny = true;
      for (const d of antiScamList) collected.add(d);
    }

    if (fetchedAny && collected.size > 0) {
      this.domains = collected;
      this.lastUpdated = new Date();
      this.saveToDiskCache();
      console.log(`[PhishingService] Loaded ${this.domains.size} phishing/scam domains.`);
    } else if (this.domains.size > 0) {
      console.warn(
        `[PhishingService] Feed refresh failed; retaining ${this.domains.size} cached domains.`
      );
    }

    return this.domains.size;
  }

  private async fetchDomainFeed(url: string, label: string): Promise<string[] | null> {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'OBLIVION-Discord-Bot/1.0' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        console.warn(`[PhishingService] HTTP ${res.status} fetching ${label} (${url})`);
        return null;
      }
      const json: unknown = await res.json();
      return parsePhishingJsonPayload(json);
    } catch (err) {
      console.warn(
        `[PhishingService] Error fetching ${label}:`,
        err instanceof Error ? err.message : err
      );
      return null;
    }
  }

  private loadFromDiskCache(): void {
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const raw = fs.readFileSync(this.cachePath, 'utf8');
      const parsed = JSON.parse(raw) as PhishingCacheFile;
      if (Array.isArray(parsed.domains)) {
        this.domains = new Set(parsed.domains);
        this.lastUpdated = parsed.updatedAt ? new Date(parsed.updatedAt) : null;
        console.log(`[PhishingService] Restored ${this.domains.size} domains from disk cache.`);
      }
    } catch (err) {
      console.warn('[PhishingService] Could not read phishing disk cache:', err);
    }
  }

  private saveToDiskCache(): void {
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const payload: PhishingCacheFile = {
        updatedAt: (this.lastUpdated ?? new Date()).toISOString(),
        domains: Array.from(this.domains),
      };
      fs.writeFileSync(this.cachePath, JSON.stringify(payload), 'utf8');
    } catch (err) {
      console.warn('[PhishingService] Could not persist phishing cache to disk:', err);
    }
  }
}
