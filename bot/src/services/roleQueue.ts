export interface RoleQueueOptions {
  concurrency?: number;
  minDelayMs?: number;
  maxRetries?: number;
}

interface QueuedEntry<T> {
  key: string;
  task: () => Promise<T>;
  resolvers: Array<{ resolve: (val: T) => void; reject: (err: unknown) => void }>;
  reRunTask?: () => Promise<T>;
  reRunResolvers: Array<{ resolve: (val: T) => void; reject: (err: unknown) => void }>;
}

/**
 * Rate-limit-aware, per-member coalescing queue for Discord guild member edits.
 * Rapid repeated sync triggers for the same member collapse into a single execution.
 */
export class RoleSyncQueue {
  private readonly concurrency: number;
  private readonly minDelayMs: number;
  private readonly maxRetries: number;

  private readonly pendingKeys: string[] = [];
  private readonly entries = new Map<string, QueuedEntry<unknown>>();
  private readonly activeKeys = new Set<string>();
  private runningCount = 0;
  private lastStartMs = 0;
  private scheduleTimer: NodeJS.Timeout | null = null;

  constructor(options?: RoleQueueOptions) {
    this.concurrency = options?.concurrency ?? 2;
    this.minDelayMs = options?.minDelayMs ?? 250;
    this.maxRetries = options?.maxRetries ?? 3;
  }

  enqueue<T>(memberId: string, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const existing = this.entries.get(memberId) as QueuedEntry<T> | undefined;

      if (existing) {
        if (this.activeKeys.has(memberId)) {
          // Currently running: schedule one coalesced follow-up run with latest state
          existing.reRunTask = task;
          existing.reRunResolvers.push({ resolve, reject });
        } else {
          // Still waiting in queue: replace with latest task and share resolution
          existing.task = task;
          existing.resolvers.push({ resolve, reject });
        }
        return;
      }

      const entry: QueuedEntry<T> = {
        key: memberId,
        task,
        resolvers: [{ resolve, reject }],
        reRunResolvers: [],
      };
      this.entries.set(memberId, entry as QueuedEntry<unknown>);
      this.pendingKeys.push(memberId);
      this.pump();
    });
  }

  getPendingSize(): number {
    return this.pendingKeys.length + this.runningCount;
  }

  private pump(): void {
    if (this.runningCount >= this.concurrency || this.pendingKeys.length === 0) {
      return;
    }

    const now = Date.now();
    const waitMs = Math.max(0, this.lastStartMs + this.minDelayMs - now);
    if (waitMs > 0) {
      if (!this.scheduleTimer) {
        this.scheduleTimer = setTimeout(() => {
          this.scheduleTimer = null;
          this.pump();
        }, waitMs);
      }
      return;
    }

    const key = this.pendingKeys.shift();
    if (!key) return;

    const entry = this.entries.get(key);
    if (!entry) {
      this.pump();
      return;
    }

    this.runningCount++;
    this.activeKeys.add(key);
    this.lastStartMs = Date.now();

    void this.executeEntry(entry);

    // Try launching another slot if concurrency permits
    if (this.runningCount < this.concurrency && this.pendingKeys.length > 0) {
      this.pump();
    }
  }

  private async executeEntry(entry: QueuedEntry<unknown>): Promise<void> {
    try {
      const result = await this.runWithRetry(entry.task);
      for (const r of entry.resolvers) {
        r.resolve(result);
      }
    } catch (err) {
      for (const r of entry.resolvers) {
        r.reject(err);
      }
    } finally {
      this.runningCount--;
      this.activeKeys.delete(entry.key);

      if (entry.reRunTask) {
        // Re-enqueue coalesced follow-up run
        entry.task = entry.reRunTask;
        entry.resolvers = entry.reRunResolvers;
        entry.reRunTask = undefined;
        entry.reRunResolvers = [];
        this.pendingKeys.push(entry.key);
      } else {
        this.entries.delete(entry.key);
      }

      this.pump();
    }
  }

  private async runWithRetry<T>(task: () => Promise<T>): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        return await task();
      } catch (err: unknown) {
        attempt++;
        const status = extractHttpStatus(err);
        const retryAfterMs = extractRetryAfterMs(err);
        const isRetryable = status === 429 || (status !== null && status >= 500 && status < 600);

        if (!isRetryable || attempt > this.maxRetries) {
          throw err;
        }

        const delayMs = retryAfterMs ?? Math.min(1000 * Math.pow(2, attempt - 1), 10_000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
}

function extractHttpStatus(err: unknown): number | null {
  if (err && typeof err === 'object' && 'status' in err) {
    const val = (err as { status: unknown }).status;
    if (typeof val === 'number') return val;
  }
  return null;
}

function extractRetryAfterMs(err: unknown): number | null {
  if (err && typeof err === 'object' && 'rawError' in err) {
    const raw = (err as { rawError?: { retry_after?: unknown } }).rawError;
    if (raw && typeof raw.retry_after === 'number' && raw.retry_after > 0) {
      return Math.ceil(raw.retry_after * 1000) + 150;
    }
  }
  return null;
}
