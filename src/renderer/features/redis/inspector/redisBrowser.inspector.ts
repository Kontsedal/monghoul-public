/**
 * The key browser's inspector: one key's facts and value, read on select and Refresh, with Load
 * more by the type's cursor. One read per tab; Stop keeps what was read. Another key's read holds
 * the current key for `KEY_HOLD_MS`, so the pane never blanks between keys.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import type { RedisValueToken } from '@shared/providers/redis/redisBytesText';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import type {
  RedisInspectorPage,
  RedisInspectorRead,
  RedisInspectorRequest,
  RedisInspectorWrite
} from '@shared/providers/redis/redisInspector';
import { redisBytesCut } from '@shared/providers/redis/redisReply';
import { bytesText, typeWord } from '../redisKeyLook';
import { jsonValueOf, prettyJsonText } from '../values/redisJsonText';
import {
  isBinaryValue,
  joinChunks,
  shownBytes,
  TEXT_TAB_BYTES,
  valueLines
} from '../values/redisValue.bytes';
import { atCap, loadedCount, mergePage, type RedisMergedValue } from './redisInspector.value';
import { type TtlState, ttlState } from './redisKeyTtl';

/** What a size command counts, for the inspector's Size row. */
const SIZE_NOUNS: Readonly<Record<string, [string, string]>> = {
  HLEN: ['field', 'fields'],
  LLEN: ['item', 'items'],
  SCARD: ['member', 'members'],
  ZCARD: ['member', 'members'],
  XLEN: ['entry', 'entries'],
  STRLEN: ['byte', 'bytes']
};

/** A size in words, such as `30 fields`; the command and its count when the command is new. */
function sizeText(size: { command: string; count: string }): string {
  const nouns = SIZE_NOUNS[size.command];
  if (!nouns) return `${size.command} ${size.count}`;
  const count = BigInt(size.count);
  return `${count.toLocaleString('en-US')} ${count === 1n ? nouns[0] : nouns[1]}`;
}

/** In ms; a local server answers within it. */
export const KEY_HOLD_MS = 150;

export interface RedisInspectorState {
  base64: string;
  /** `more` is a Load more in flight: the value read so far stays on view. */
  phase: 'reading' | 'more' | 'done';
  /** The key came from Go to key, not from a row. */
  goTo: boolean;
  fact?: RedisKeyFact;
  readAt?: number;
  /** The read itself failed, in its words. */
  error?: string;
  /** The answer's state; `ok` holds a value. */
  answer?: RedisInspectorRead['state'];
  /** The type the key had before, for a `changed` answer. */
  was?: string;
  /** The server's words of a `denied` or `error` answer. */
  words?: string;
  value?: RedisMergedValue;
  /** The last page: where the next starts, its unit and why it is short. */
  page?: RedisInspectorPage;
  /** The type the pages came from: Load more sends it as `expect`. */
  type?: string;
  /** The key's size changed between two pages: rows may be missing or repeated. */
  changedWhilePaging?: boolean;
  /** Stop ended the read before an answer. */
  stopped?: boolean;
  /** The server refused the next page or found it too large: Load more is off. */
  moreRefused?: boolean;
  /** The JSON path of a part read. */
  path?: string;
  /** Whether the inspector may stage changes, as the read said. */
  write?: RedisInspectorWrite;
}

/** The read the inspector sends: the route's input without the profile and the database. */
export type RedisInspectorPageRequest = Pick<RedisInspectorRequest, 'key' | 'cursor'> &
  Partial<Pick<RedisInspectorRequest, 'expect' | 'path'>>;

/** A string value as the Text and Hex tabs show it. */
export interface RedisStringView {
  /** Every byte read so far, for the Hex tab. */
  bytes: Uint8Array;
  /** The bytes with an incomplete last character held back: what Copy Value copies. */
  shown: Uint8Array;
  /** The rows of the Text tab, with an incomplete last character held back. */
  rows: RedisValueToken[][];
  /** The Text tab shows the first 2 MiB only; the Hex tab shows every byte. */
  textCut: boolean;
  /** The value has an escape, so the Hex tab shows first. */
  binary: boolean;
}

export type RedisValueTab =
  'text' | 'hex' | 'json' | 'tree' | 'raw' | 'entries' | 'groups' | 'info';

/** A JSON text as the JSON tab, the Tree and Raw show it. */
export interface RedisJsonView {
  /** The lossless document for the tree, or null: cut, not UTF-8, or not JSON. */
  document: unknown | null;
  /** The Raw tab's rows: the text re-indented token by token. */
  rows: RedisValueToken[][];
  /** The text holds only the start of the value. */
  cut: boolean;
}

export interface RedisInspectorApi {
  readonly state: ReadSignal<RedisInspectorState | null>;
  /** A string value's bytes and rows, or null for another value. */
  readonly stringValue: ReadSignal<RedisStringView | null>;
  /** The JSON of a JSON key or of a string that holds JSON, or null. */
  readonly jsonView: ReadSignal<RedisJsonView | null>;
  /** By JSON path, or the whole key again with none. */
  readPath(path: string | null): void;
  /** The tab of a string value: the one chosen, else Hex for a binary value and Text for text. */
  readonly valueTab: ReadSignal<RedisValueTab>;
  setValueTab(tab: RedisValueTab): void;
  /** Whether Load more reads a next page: one is there, and the value is under its caps. */
  readonly canLoadMore: ReadSignal<boolean>;
  inspect(base64: string, options?: { goTo?: boolean }): void;
  refresh(): void;
  loadMore(): void;
  /** Ends the read in flight; the value read so far stays. */
  stop(): void;
  clear(): void;
  /** Bumped at the start of each read, Load more included. */
  readonly readCount: ReadSignal<number>;
  /** How many of those reads were a Load more. */
  readonly moreCount: ReadSignal<number>;
}

/** One row of a fact in the inspector. */
export interface InspectorRow {
  label: string;
  /** The words; for the TTL row, its words at the read. */
  value: string;
  title?: string;
  /** The TTL row's read, which the view counts down from. */
  ttl?: { pttl: string | undefined; readAt: number };
}

export function inspectorRows(fact: RedisKeyFact, readAt: number): InspectorRow[] {
  const ttl = ttlState(fact.pttl, readAt, readAt);
  return [
    { label: 'Type', value: typeWord(fact.type ?? 'unknown'), title: fact.type ?? 'unknown' },
    // An `ok` fact always has its TTL row: one with no readable PTTL says Unknown.
    {
      label: 'TTL',
      value: TTL_WORDS[ttl.kind] ?? (ttl.kind === 'expires' ? ttl.text : ''),
      ttl: { pttl: fact.pttl, readAt }
    },
    ...(fact.encoding ? [{ label: 'Encoding', value: fact.encoding }] : []),
    ...(fact.size
      ? [
          {
            label: 'Size',
            value: sizeText(fact.size),
            title: `${fact.size.command} ${fact.size.count}`
          }
        ]
      : []),
    // MEMORY USAGE SAMPLES 5 is an estimate; the title says so.
    ...(fact.memory
      ? [
          {
            label: 'Memory',
            value: `${bytesText(BigInt(fact.memory))} in memory`,
            title: `MEMORY USAGE ${BigInt(fact.memory).toLocaleString('en-US')} bytes. Estimated by Redis from 5 samples.`
          }
        ]
      : [])
  ];
}

/** The words of each TTL state that does not count. */
export const TTL_WORDS: Readonly<Partial<Record<TtlState['kind'], string>>> = {
  none: 'No TTL',
  'maybe-expired': 'May have expired',
  unknown: 'Unknown'
};

/** The words of a page's unit, one and many. */
const UNIT_NOUNS: Readonly<Record<RedisInspectorPage['unit'], [string, string]>> = {
  bytes: ['byte', 'bytes'],
  fields: ['field', 'fields'],
  items: ['item', 'items'],
  members: ['member', 'members'],
  entries: ['entry', 'entries']
};

/** What the value's footer says: how much of the value the inspector holds. */
export interface RedisValueFooterInfo {
  /** The rows or bytes held. */
  loaded: number;
  /** The size command's count while partial, else the count held; null with no size. */
  total: number | null;
  unit: RedisInspectorPage['unit'];
  /** The unit's word for `total`, or for `loaded` with no total. */
  noun: string;
  /** A next page exists, or the key moved while paging: the value is not whole. */
  partial: boolean;
  /** At a cap Load more is off: why, and where the rest is. */
  capNote: string | null;
}

/** The words of a cap in the footer. */
const CAP_TEXT = 'The inspector stops here: read the rest with redis-cli.';

/** The footer of an `ok` value; a last page's count is what it holds. */
export function footerOf(state: RedisInspectorState): RedisValueFooterInfo | null {
  if (state.answer !== 'ok' || !state.page) return null;
  const loaded = loadedCount(state.value);
  const partial = state.page.next !== null || state.changedWhilePaging === true;
  const size = state.fact?.size?.count;
  const total = !partial ? loaded : size === undefined ? null : Number(size);
  const nouns = UNIT_NOUNS[state.page.unit];
  return {
    loaded,
    total,
    unit: state.page.unit,
    noun: (total ?? loaded) === 1 ? nouns[0] : nouns[1],
    partial,
    capNote: state.page.next && atCap(state.value) ? CAP_TEXT : null
  };
}

export function footerText(info: RedisValueFooterInfo): string {
  const loaded = bytesText(BigInt(info.loaded));
  const total = info.total === null ? null : bytesText(BigInt(info.total));
  // Two sizes that round to one text say the exact bytes, so a part never reads as the whole.
  if (info.unit === 'bytes' && (loaded !== total || info.loaded === info.total)) {
    return `Loaded ${loaded}${total === null ? '' : ` of ${total}`}`;
  }
  const of = info.total === null ? '' : ` of ${info.total.toLocaleString('en-US')}`;
  return `Loaded ${info.loaded.toLocaleString('en-US')}${of} ${info.noun}`;
}

export function createRedisInspector(
  ctx: Ctx,
  options: {
    read(request: RedisInspectorPageRequest, signal: AbortSignal): Promise<RedisInspectorRead>;
    /** The answer, for the list's fact of the key. */
    onFact(fact: RedisKeyFact): void;
    now?: () => number;
    /** The hold of the key before while another key is read; `KEY_HOLD_MS` by default. */
    holdMs?: number;
  }
): RedisInspectorApi {
  const now = options.now ?? Date.now;
  const state = signal<RedisInspectorState | null>(null);
  /** The tab the user chose for this key, or null for the default (never saved). */
  const chosenTab = signal<RedisValueTab | null>(null);
  /** The last string view and what it was built from: a phase change builds nothing. */
  let built: { value: unknown; more: boolean; view: RedisStringView } | null = null;
  const stringValue = computed<RedisStringView | null>(() => {
    const current = state.value;
    if (current?.value?.shape !== 'string') {
      // A key left or closed does not hold its bytes.
      built = null;
      return null;
    }
    const more = !!current.page?.next;
    if (built?.value === current.value && built.more === more) return built.view;
    const bytes = joinChunks(current.value.chunks);
    const shown = shownBytes(bytes, more);
    // The Text tab reads the first 2 MiB, ending on a whole character.
    const textCut = shown.length > TEXT_TAB_BYTES;
    const rows = valueLines(textCut ? shownBytes(shown.subarray(0, TEXT_TAB_BYTES), true) : shown);
    const view = { bytes, shown, rows, textCut, binary: isBinaryValue(rows) };
    built = { value: current.value, more, view };
    return view;
  });
  /** The last JSON view of a string and what it was built from. */
  let builtJson: { value: unknown; more: boolean; view: RedisJsonView | null } | null = null;
  const jsonView = computed<RedisJsonView | null>(() => {
    const current = state.value;
    if (current?.value?.shape === 'string') {
      const more = !!current.page?.next;
      if (builtJson?.value === current.value && builtJson.more === more) return builtJson.view;
      // Whole documents up to 2 MiB, as the Text tab reads.
      const bytes = stringValue.value?.bytes;
      const document =
        !more && bytes && bytes.length <= TEXT_TAB_BYTES ? jsonValueOf(bytes, false) : null;
      const view = document === null ? null : { document, rows: [], cut: false };
      builtJson = { value: current.value, more, view };
      return view;
    }
    builtJson = null;
    // A JSON key's text is cut at 1 MiB, so its Raw rows are cheap.
    if (current?.value?.shape !== 'reply' || current.value.reply.kind !== 'bulk') return null;
    const reply = current.value.reply;
    const bytes = bytesOfBase64(reply.bytes.base64);
    const cut = redisBytesCut(reply.bytes);
    const document = jsonValueOf(bytes, cut);
    const text = new TextDecoder().decode(bytes);
    const rows = valueLines(
      new TextEncoder().encode(document === null ? text : prettyJsonText(text))
    );
    return { document, rows, cut };
  });
  /** The default tab of the first page, kept while Load more adds pages. */
  const firstTab = signal<RedisValueTab | null>(null);
  /** The default tab of the value on view. */
  const defaultTab = computed<RedisValueTab>(() => {
    const current = state.value;
    if (current?.fact?.type === 'stream') return 'entries';
    if (current?.value?.shape === 'reply') return jsonView.value?.document != null ? 'tree' : 'raw';
    return stringValue.value?.binary ? 'hex' : 'text';
  });
  /** The newest read; an answer for a key the user left is dropped. */
  let generation = 0;
  const readCount = signal(0);
  const moreCount = signal(0);
  let running: AbortController | null = null;
  const cancel = () => {
    generation++;
    running?.abort();
    running = null;
  };
  const holdMs = options.holdMs ?? KEY_HOLD_MS;
  /** The key whose read is in flight while the key before is still on view. */
  let pending: { base64: string; goTo: boolean } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the hold with no change of the state: the caller sets the state itself. */
  const dropHold = () => {
    pending = null;
    if (holdTimer !== undefined) clearTimeout(holdTimer);
    holdTimer = undefined;
  };
  /** Ends the hold: the key in flight shows as a read. */
  const flushHold = () => {
    const next = pending;
    if (!next) return;
    dropHold();
    // Another key starts on its own default tab.
    chosenTab.set(null);
    state.set({ base64: next.base64, phase: 'reading', goTo: next.goTo });
  };
  ctx.onDispose(() => {
    cancel();
    dropHold();
  });

  /** First page, `held`'s next page, or one JSON `path`. */
  async function read(
    base64: string,
    goTo: boolean,
    held?: RedisInspectorState,
    path?: string,
    hold = false
  ): Promise<void> {
    cancel();
    readCount.set(readCount.peek() + 1);
    if (held) moreCount.set(moreCount.peek() + 1);
    const mine = generation;
    const abort = new AbortController();
    running = abort;
    const next = held?.page?.next;
    const typeBefore = state.peek()?.fact?.type;
    if (hold) {
      // The hold counts from the first key left, so a run of keys cannot extend it.
      pending = { base64, goTo };
      holdTimer ??= setTimeout(flushHold, holdMs);
    } else {
      dropHold();
      state.set(
        held
          ? { ...held, phase: 'more', stopped: false }
          : { base64, phase: 'reading', goTo, ...(path === undefined ? {} : { path }) }
      );
    }
    try {
      const answer = await options.read(
        next && held?.type !== undefined
          ? { key: base64, cursor: next, expect: held.type }
          : { key: base64, cursor: '0', ...(path === undefined ? {} : { path }) },
        abort.signal
      );
      if (mine !== generation) return;
      running = null;
      // An answer inside the hold takes the place of the key before in one step.
      if (pending) {
        dropHold();
        chosenTab.set(null);
      }
      options.onFact(answer.fact);
      const readAt = now();
      // A tab chosen for the old type means nothing for the new one.
      const typeAfter = answer.fact?.type;
      if (typeBefore !== undefined && typeAfter !== undefined && typeAfter !== typeBefore) {
        chosenTab.set(null);
      }
      if (answer.state === 'ok') {
        if (!held) firstTab.set(null);
        const before = held?.fact?.size?.count;
        const after = answer.fact.size?.count;
        state.set({
          base64,
          phase: 'done',
          goTo,
          fact: answer.fact,
          readAt,
          answer: 'ok',
          ...(path === undefined ? {} : { path }),
          value: mergePage(held?.value, answer, readAt),
          page: answer.page,
          ...(answer.fact.type === undefined ? {} : { type: answer.fact.type }),
          ...(answer.write === undefined ? {} : { write: answer.write }),
          ...(held?.changedWhilePaging || (before !== undefined && before !== after)
            ? { changedWhilePaging: true }
            : {})
        });
        if (!held) firstTab.set(defaultTab.peek());
        return;
      }
      // A refused Load more keeps the pages; a gone or changed key drops them.
      if (
        held?.value &&
        (answer.state === 'error' || answer.state === 'denied' || answer.state === 'too-large')
      ) {
        state.set({
          ...held,
          phase: 'done',
          // Load more would get the same answer: it is off until Refresh.
          moreRefused: true,
          error:
            answer.state === 'too-large'
              ? 'The next page is too large to read here.'
              : answer.state === 'denied'
                ? 'No permission to read the next page.'
                : answer.error
        });
        return;
      }
      state.set({
        base64,
        phase: 'done',
        goTo,
        fact: answer.fact,
        readAt,
        answer: answer.state,
        ...(path === undefined ? {} : { path }),
        ...(answer.state === 'changed' ? { was: answer.was } : {}),
        ...('error' in answer && answer.error ? { words: answer.error } : {})
      });
    } catch (error) {
      if (mine !== generation) return;
      running = null;
      if (pending) {
        dropHold();
        chosenTab.set(null);
      }
      // A failed Load more keeps the value read so far, with the failure beside it.
      state.set({
        ...(held ?? { base64, goTo }),
        phase: 'done',
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
    state,
    readCount,
    moreCount,
    stringValue,
    jsonView,
    valueTab: computed(() => chosenTab.value ?? firstTab.value ?? defaultTab.value),
    readPath(path) {
      flushHold();
      const current = state.peek();
      if (!current) return;
      chosenTab.set(null);
      void read(current.base64, current.goTo, undefined, path ?? undefined);
    },
    setValueTab: (tab) => chosenTab.set(tab),
    canLoadMore: computed(() => {
      const current = state.value;
      return (
        current?.phase === 'done' &&
        current.answer === 'ok' &&
        !current.moreRefused &&
        !!current.page?.next &&
        !atCap(current.value)
      );
    }),
    inspect(base64, inspectOptions) {
      const goTo = inspectOptions?.goTo === true;
      const shown = state.peek();
      // Hold the shown key until the answer or the hold ends.
      if (holdMs > 0 && shown?.phase === 'done' && shown.base64 !== base64) {
        void read(base64, goTo, undefined, undefined, true);
        return;
      }
      // Back to the shown key: end the other read.
      if (pending && shown?.base64 === base64) {
        cancel();
        dropHold();
        return;
      }
      // Another key starts on its own default tab.
      if (shown?.base64 !== base64) chosenTab.set(null);
      void read(base64, goTo);
    },
    refresh() {
      flushHold();
      const current = state.peek();
      if (current) void read(current.base64, current.goTo);
    },
    loadMore() {
      flushHold();
      const current = state.peek();
      if (
        current?.phase !== 'done' ||
        current.moreRefused ||
        !current.page?.next ||
        atCap(current.value)
      ) {
        return;
      }
      const { error: _error, ...held } = current;
      void read(current.base64, current.goTo, held);
    },
    stop() {
      flushHold();
      const current = state.peek();
      cancel();
      if (current && current.phase !== 'done') {
        state.set({ ...current, phase: 'done', stopped: true });
      }
    },
    clear() {
      cancel();
      dropHold();
      chosenTab.set(null);
      state.set(null);
    }
  };
}
