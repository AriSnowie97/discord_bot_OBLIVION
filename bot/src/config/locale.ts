import fs from 'fs';

type LocaleDict = Record<string, unknown>;

export class LocaleManager {
  private dict: LocaleDict;

  constructor(private readonly filePath: string) {
    this.dict = this.loadFromDisk();
  }

  reload(): void {
    this.dict = this.loadFromDisk();
  }

  t(key: string, vars?: Record<string, string | number>): string {
    const parts = key.split('.');
    let node: unknown = this.dict;
    for (const part of parts) {
      if (node && typeof node === 'object' && part in (node as LocaleDict)) {
        node = (node as LocaleDict)[part];
      } else {
        return key;
      }
    }

    if (typeof node !== 'string') {
      return key;
    }

    if (!vars) {
      return node;
    }

    return node.replace(/\{(\w+)\}/g, (_match, name: string) => {
      return name in vars ? String(vars[name]) : `{${name}}`;
    });
  }

  private loadFromDisk(): LocaleDict {
    if (!fs.existsSync(this.filePath)) {
      throw new Error(`Locale file not found: ${this.filePath}`);
    }
    const raw = fs.readFileSync(this.filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid locale file JSON object: ${this.filePath}`);
    }
    return parsed as LocaleDict;
  }
}
