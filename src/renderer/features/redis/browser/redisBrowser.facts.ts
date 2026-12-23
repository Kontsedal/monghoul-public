/**
 * The key facts of the rows in view. The view says which keys it shows; 150 ms after the range
 * stops moving, one `redisKeyFacts` read takes up to 200 of them that have no fact yet. One read
 * is in flight a tab, so a fast scroll sends a few reads, not fifty, on the browse connection every
 * catalog read shares. A key that leaves the view before its read starts is not sent. A fact stays
 * until a new scan, F5 or an edit; nothing polls.
 *
 * A read's answer is older than a clear, and older than an F5 or a put of one of its keys that
 * came while it was out: the loader drops it for those.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { RD_KEY_FACTS_PAGE } from '@shared/providers/redis/redisLimits';

export type RedisFactEntry =
  | { fact: RedisKeyFact; readAt: number }
  /** The read itself failed: the key shows `Facts not read`, and F5 reads it again. */
  | { error: string; readAt: number };

export interface RedisFactsLoader {
  readonly facts: ReadSignal<ReadonlyMap<string, RedisFactEntry>>;
  /** The keys in view, as base64: the next read takes from these. */
  want(keys: readonly string[]): void;
  /** Forgets every fact: a new scan, an edit. */
  clear(): void;
  /** Forgets these keys' facts and reads them again: F5 on the rows in view. */
  refresh(keys: readonly string[]): void;
  /** A fact another read brought, such as the inspector's. */
  put(fact: RedisKeyFact): void;
  dispose(): void;
}

export function createFactsLoader(options: {
  read(keys: string[]): Promise<RedisKeyFact[]>;
  delayMs?: number;
  now?: () => number;
}): RedisFactsLoader {
  const delay = options.delayMs ?? 150;
  const now = options.now ?? Date.now;
  const facts = signal<ReadonlyMap<string, RedisFactEntry>>(new Map());
  let wanted: readonly string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  /** A clear drops the answer of a read it did not wait for. */
  let generation = 0;
  let disposed = false;
  /**
   * The keys F5 read again, or another read put, while a read was in flight: its answer for them
   * is older.
   */
  let newerDuringRead = new Set<string>();

  const unknown = () => {
    const known = facts.peek();
    return wanted.filter((key) => !known.has(key));
  };

  function schedule(): void {
    // A disposed loader reads nothing more, a read in flight included.
    if (disposed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, delay);
  }

  async function run(): Promise<void> {
    if (inFlight) return;
    const keys = unknown().slice(0, RD_KEY_FACTS_PAGE);
    if (keys.length === 0) return;
    inFlight = true;
    newerDuringRead = new Set();
    const mine = generation;
    try {
      const answer = await options.read(keys);
      if (mine !== generation) return;
      const next = new Map(facts.peek());
      for (const fact of answer) {
        if (!newerDuringRead.has(fact.key)) next.set(fact.key, { fact, readAt: now() });
      }
      facts.set(next);
    } catch (error) {
      if (mine !== generation) return;
      const next = new Map(facts.peek());
      const text = error instanceof Error ? error.message : String(error);
      for (const key of keys) {
        if (!newerDuringRead.has(key)) next.set(key, { error: text, readAt: now() });
      }
      facts.set(next);
    } finally {
      inFlight = false;
      // Rows that came into view during the read are read next, with no retry of a failure.
      if (unknown().length > 0) schedule();
    }
  }

  return {
    facts,
    want(keys) {
      wanted = keys;
      if (unknown().length > 0) schedule();
    },
    clear() {
      // A read in flight still ends first: its answer is dropped, and one read stays the bound.
      generation++;
      facts.set(new Map());
    },
    refresh(keys) {
      const next = new Map(facts.peek());
      for (const key of keys) next.delete(key);
      facts.set(next);
      if (inFlight) for (const key of keys) newerDuringRead.add(key);
      if (unknown().length > 0) schedule();
    },
    put(fact) {
      const next = new Map(facts.peek());
      next.set(fact.key, { fact, readAt: now() });
      facts.set(next);
      // A read in flight may have read the key before an edit: its answer must not undo this.
      if (inFlight) newerDuringRead.add(fact.key);
    },
    dispose() {
      disposed = true;
      generation++;
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
