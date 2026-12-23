/**
 * The words of the inspector's band: one note row for the key's state (what shows instead of a
 * value, or what went wrong), with its tone and one button, and one outcome row for the newer (by
 * `seq`) of the last key action and Apply. A key action's outcome counts only over its key; a
 * success clears when a later read starts (`afterRead`), an error stays until the user acts. A
 * committed Apply whose new field, member or entry is off the visible page says where (`addedNote`:
 * Show it, or Load more), and Load more does not clear that line.
 */

import type { RedisKeyOutcome } from '../keyActions/redisBrowser.keyWrites';
import { typeWord } from '../redisKeyLook';
import type { RedisInspectorState } from './redisBrowser.inspector';
import type { RedisAddedParts, RedisEditOutcome } from './redisInspector.edit';

/** The button of a note: Refresh or Close. */
type BandAction = 'refresh' | 'close';

export interface BandNote {
  id: string;
  tone: 'plain' | 'warning' | 'error';
  text: string;
  /** The server's own words, when the text holds only a part of them. */
  title?: string;
  action?: BandAction;
}

export interface BandOutcome {
  /** `key` for a key action, `draft` for an Apply. */
  id: 'key' | 'draft';
  tone: 'success' | 'error';
  text: string;
  /** The keys an unknown outcome may have written. */
  check?: readonly string[];
  /** The button of an added part's note: turn the grid to a page, or Load more. */
  show?: AddedAction;
}

/** Where the grid shows the loaded rows: their shown order, the page size and the page on view. */
export interface BandGridView {
  order: readonly number[];
  pageSize: number;
  page: number;
}

export type AddedAction = { kind: 'page'; page: number; label: string } | { kind: 'more' };

/** The words of a read that failed with the server's words, with no full stop of its own. */
function failedText(words: string | undefined): string {
  const trimmed = words?.trim().replace(/\.$/, '');
  return trimmed ? `The read failed. Redis said: ${trimmed}.` : 'The read failed.';
}

/** The note of the key on view, or null when the value shows with nothing to say. */
function noteOf(state: RedisInspectorState, database: number): BandNote | null {
  if (state.phase === 'reading') return { id: 'reading', tone: 'plain', text: 'Reading the key…' };
  if (state.error && !state.value) {
    return {
      id: 'thrown',
      tone: 'error',
      text: `The read failed. ${state.error}`,
      action: 'refresh'
    };
  }
  if (state.stopped && !state.answer) {
    return {
      id: 'stopped',
      tone: 'plain',
      text: 'Stopped before the key was read.',
      action: 'refresh'
    };
  }
  switch (state.answer) {
    case 'gone':
      return {
        id: 'gone',
        tone: 'warning',
        text: state.goTo ? `No key with this name in db${database}.` : 'This key no longer exists.',
        action: 'close'
      };
    case 'denied':
      return {
        id: 'denied',
        tone: 'warning',
        text: 'No permission to read this key.',
        ...(state.words ? { title: state.words } : {})
      };
    case 'changed':
      return {
        id: 'changed',
        tone: 'warning',
        text: `This key is now a ${typeWord(state.fact?.type ?? 'unknown')}. It was a ${typeWord(
          state.was ?? 'unknown'
        )}.`,
        action: 'refresh'
      };
    case 'error':
      return {
        id: 'error',
        tone: 'error',
        text: failedText(state.words),
        ...(state.words ? { title: state.words } : {}),
        action: 'refresh'
      };
    case 'too-large':
      return {
        id: 'too-large',
        tone: 'warning',
        text: 'The value is too large to show here. Read a part of it with redis-cli.'
      };
    default:
      break;
  }
  // A failed Load more keeps the value read so far, with the failure beside it. A key that
  // changed while it was paged also offers Refresh there.
  if (state.value && state.error) {
    return {
      id: 'more-failed',
      tone: 'error',
      text: state.error,
      ...(state.changedWhilePaging ? { action: 'refresh' as const } : {})
    };
  }
  if (state.changedWhilePaging) {
    return {
      id: 'paged',
      tone: 'warning',
      text: 'The key changed while you paged.',
      action: 'refresh'
    };
  }
  return null;
}

/** The loaded row of the newest stream entry: the one a `*` ID made, when every page is read. */
function newestRow(rows: readonly (readonly unknown[])[], at: number): number {
  let best = -1;
  let bestId: [bigint, bigint] | null = null;
  rows.forEach((row, index) => {
    const match = /^([0-9]+)-([0-9]+)$/.exec(String(row[at]));
    if (!match) return;
    const id: [bigint, bigint] = [BigInt(match[1] ?? 0), BigInt(match[2] ?? 0)];
    if (!bestId || id[0] > bestId[0] || (id[0] === bestId[0] && id[1] > bestId[1])) {
      best = index;
      bestId = id;
    }
  });
  return best;
}

/**
 * Where the parts an Apply added are, when the grid does not show them, or null. A
 * part on another grid page names that page, with Show it; a part past the loaded rows, while
 * pages are left, offers Load more. A stream entry with a `*` ID is the newest entry.
 */
export function addedNote(
  state: RedisInspectorState,
  added: RedisAddedParts,
  grid: BandGridView | null
): { text: string; action?: AddedAction } | null {
  if (state.phase !== 'done' || state.answer !== 'ok') return null;
  const table = state.value?.shape === 'table' ? state.value.table : null;
  if (!table) return null;
  const next = state.page?.next ?? null;
  const at = table.columns.findIndex((column) => column.name === added.column);
  let missing = 0;
  /** Loaded, but out of the grid's shown rows: a filter hides it. */
  let hidden = 0;
  const pages: number[] = [];
  for (const name of added.names) {
    const row =
      at < 0
        ? -1
        : name === null
          ? next === null
            ? newestRow(table.rows, at)
            : -1
          : table.rows.findIndex((each) => each[at] === name);
    if (row < 0) {
      missing++;
      continue;
    }
    const place = grid ? grid.order.indexOf(row) : -1;
    if (grid && place < 0) {
      hidden++;
      continue;
    }
    const page = grid && place >= 0 ? Math.floor(place / grid.pageSize) + 1 : null;
    if (grid && page !== null && page !== grid.page) pages.push(page);
  }
  const [one, many] = added.nouns;
  const which = added.names.length === 1 ? 'The' : '1';
  if (missing > 0 && next !== null) {
    const text =
      missing === 1
        ? `${which} new ${one} is not in the loaded rows.`
        : `${missing} new ${many} are not in the loaded rows.`;
    return { text, action: { kind: 'more' } };
  }
  const filtered =
    hidden === 0
      ? ''
      : hidden === 1
        ? `${added.names.length === 1 ? 'The' : '1'} new ${one} is hidden by the filter.`
        : `${hidden} new ${many} are hidden by the filter.`;
  if (pages.length === 0) return filtered ? { text: filtered } : null;
  const first = Math.min(...pages);
  const more = filtered ? ` ${filtered}` : '';
  if (pages.length === 1) {
    return {
      text: `${which} new ${one} is on page ${first}.${more}`,
      action: { kind: 'page', page: first, label: 'Show it' }
    };
  }
  const text = pages.every((page) => page === first)
    ? `${pages.length} new ${many} are on page ${first}.`
    : `${pages.length} new ${many} are on other pages, the first on page ${first}.`;
  return {
    text: `${text}${more}`,
    action: { kind: 'page', page: first, label: `Show page ${first}` }
  };
}

/** An outcome that still shows: an error always, a success until a later read starts. */
const shows = (outcome: RedisEditOutcome, readCount: number) =>
  outcome.tone === 'error' || readCount <= outcome.afterRead;

/**
 * The outcome row: the newer outcome by `seq`, if it still shows, or null. The newer one is picked
 * first, so an older error does not come back when a newer success goes.
 */
function outcomeOf(
  state: RedisInspectorState,
  keyOutcome: RedisKeyOutcome | null,
  draftOutcome: RedisEditOutcome | null,
  readCount: number,
  moreCount: number,
  grid: BandGridView | null
): BandOutcome | null {
  const key = keyOutcome && keyOutcome.key === state.base64 ? keyOutcome : null;
  if (key && (!draftOutcome || key.seq > draftOutcome.seq)) {
    if (!shows(key, readCount)) return null;
    return {
      id: 'key',
      tone: key.tone,
      text: key.text,
      ...(key.check ? { check: key.check } : {})
    };
  }
  if (!draftOutcome) return null;
  // A Load more does not end the line of added parts: only the other reads count.
  const reads =
    draftOutcome.moreAt === undefined ? readCount : readCount - (moreCount - draftOutcome.moreAt);
  if (!shows(draftOutcome, reads)) return null;
  const note = draftOutcome.added ? addedNote(state, draftOutcome.added, grid) : null;
  return {
    id: 'draft',
    tone: draftOutcome.tone,
    text: note ? `${draftOutcome.text} ${note.text}` : draftOutcome.text,
    ...(note?.action ? { show: note.action } : {})
  };
}

/** The note row and the outcome row of the band. */
export function bandRows(input: {
  state: RedisInspectorState;
  database: number;
  keyOutcome: RedisKeyOutcome | null;
  draftOutcome: RedisEditOutcome | null;
  /** The inspector's `readCount` now. */
  readCount: number;
  /** The inspector's `moreCount` now: the reads that were a Load more. */
  moreCount?: number;
  /** The value grid's shown order and page, for an added part's note. */
  grid?: BandGridView | null;
}): { note: BandNote | null; outcome: BandOutcome | null } {
  return {
    note: noteOf(input.state, input.database),
    outcome: outcomeOf(
      input.state,
      input.keyOutcome,
      input.draftOutcome,
      input.readCount,
      input.moreCount ?? 0,
      input.grid ?? null
    )
  };
}
