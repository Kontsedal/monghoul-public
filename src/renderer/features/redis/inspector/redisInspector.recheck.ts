/**
 * Whether a read of the key shows each staged part as the draft has it: the
 * value each change was made from (`before`), or the part absent for an add. A Refresh with
 * changes pending makes the draft stale, and a read that matches takes the stale state away,
 * because nothing the draft holds changed on the server. Pure: the draft wiring calls it.
 *
 * A part the read does not show, such as a field on a page not loaded, is not known, so the draft
 * stays stale, and `draftUnchecked` says so: Check them reads those parts on the server.
 * After a conflict, `rebasedDraft` takes each part's `before` from the read, so the changes apply
 * to the new values. The Apply's own check still compares every part on the server.
 */
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import type { RedisInspectorState } from './redisBrowser.inspector';
import type { RedisDraft, RedisStagedChange } from './redisInspector.edit';
import { wholeValueOf } from './redisInspector.editActions';
import { base64OfText, textOfBase64 } from './redisInspector.editRules';

/** The base64 of a plain text cell, or null for an empty, a binary or a cut cell. */
const textOf = (cell: SqlCell | undefined) =>
  typeof cell === 'string' ? base64OfText(cell) : null;

/** The rows of a table read, by the base64 of one column's text. */
function rowsBy(payload: TabularPayload, name: string): Map<string, readonly SqlCell[]> | null {
  const at = payload.columns.findIndex((one) => one.name === name);
  if (at < 0) return null;
  const rows = new Map<string, readonly SqlCell[]>();
  for (const row of payload.rows) {
    const key = textOf(row[at]);
    if (key !== null) rows.set(key, row);
  }
  return rows;
}

/** The base64 of a row's cell in a column, or null. */
function cellIn(payload: TabularPayload, row: readonly SqlCell[] | undefined, name: string) {
  const at = payload.columns.findIndex((one) => one.name === name);
  return at < 0 || !row ? null : textOf(row[at]);
}

/**
 * Whether one part reads as its change was made from. A part not on view is the same only when the
 * read holds every part and the change wants it absent.
 */
function partMatches(
  change: RedisStagedChange,
  state: RedisInspectorState,
  payload: TabularPayload | null,
  whole: boolean
): boolean {
  const by = (name: string) => (payload ? rowsBy(payload, name) : null);
  // Found: the value of the part's cell; absent: null; not known: undefined.
  const part = (name: string, id: string, column: string): string | null | undefined => {
    const rows = by(name);
    if (!rows || !payload) return undefined;
    const row = rows.get(id);
    if (row) return cellIn(payload, row, column) ?? undefined;
    return whole ? null : undefined;
  };
  switch (change.kind) {
    case 'hash-set':
    case 'hash-delete':
      return part('field', change.field, 'value') === change.before;
    case 'list-set':
      return (
        state.fact?.size?.count === change.length &&
        part('index', base64OfText(change.index), 'value') === change.before
      );
    case 'set-add':
      return part('member', change.member, 'member') === null;
    case 'set-remove':
      return part('member', change.member, 'member') === change.member;
    case 'zset-set':
    case 'zset-remove': {
      const score = part('member', change.member, 'score');
      if (score === undefined) return false;
      return score === null ? change.before === null : score === base64OfText(change.before ?? '');
    }
    case 'stream-add':
      // An entry to add has no value to compare.
      return true;
    case 'stream-delete':
      return part('id', base64OfText(change.id), 'id') === base64OfText(change.id);
    case 'value-set': {
      const type = state.type ?? state.fact?.type;
      const now = wholeValueOf(state, type === 'ReJSON-RL' ? 'json' : 'string');
      return 'base64' in now && now.base64 === change.before;
    }
  }
}

/** The table and whether it holds every part, of a good read of the draft's key; else null. */
function readOfDraft(draft: RedisDraft | null, state: RedisInspectorState | null) {
  if (!draft || !state || state.base64 !== draft.key) return null;
  if (state.phase !== 'done' || state.answer !== 'ok' || state.error || state.stopped) return null;
  if ((state.type ?? state.fact?.type) !== draft.expect || state.changedWhilePaging) return null;
  return {
    state,
    payload: state.value?.shape === 'table' ? state.value.table : null,
    whole: !state.page?.next
  };
}

type DraftRead = NonNullable<ReturnType<typeof readOfDraft>>;

/**
 * A part the read shows, but not as text the window can compare: a cut or binary cell, or a
 * string or JSON value too long or not text for the edit. Load more cannot help.
 */
const OPAQUE = Symbol('opaque');

/** A part's value now: its base64, null for absent, undefined when not loaded, or `OPAQUE`. */
type PartNow = string | null | undefined | typeof OPAQUE;

/**
 * A part's cell in the read: its base64, null when the read holds every part and not this one,
 * undefined when the read does not show it (a page not loaded), or `OPAQUE` for a cut or binary
 * cell.
 */
function partOf(read: DraftRead, name: string, id: string, column: string): PartNow {
  const { payload, whole } = read;
  const rows = payload ? rowsBy(payload, name) : null;
  if (!rows || !payload) return undefined;
  const row = rows.get(id);
  if (!row) return whole ? null : undefined;
  const at = payload.columns.findIndex((one) => one.name === column);
  const cell = at < 0 ? undefined : row[at];
  // A cut or a binary cell is on view, but its text is not the value.
  if (typeof cell === 'object' && cell !== null) return OPAQUE;
  return textOf(cell) ?? undefined;
}

/** A part's value now, as the read shows it. */
function nowOf(change: RedisStagedChange, read: DraftRead): PartNow {
  switch (change.kind) {
    case 'hash-set':
    case 'hash-delete':
      return partOf(read, 'field', change.field, 'value');
    case 'list-set':
      return partOf(read, 'index', base64OfText(change.index), 'value');
    case 'set-add':
    case 'set-remove':
      return partOf(read, 'member', change.member, 'member');
    case 'zset-set':
    case 'zset-remove':
      return partOf(read, 'member', change.member, 'score');
    case 'stream-add':
      return null;
    case 'stream-delete':
      return partOf(read, 'id', base64OfText(change.id), 'id');
    case 'value-set': {
      const type = read.state.type ?? read.state.fact?.type;
      const now = wholeValueOf(read.state, type === 'ReJSON-RL' ? 'json' : 'string');
      return 'base64' in now ? now.base64 : OPAQUE;
    }
  }
}

/** Whether `state`, a whole read of the draft's key, shows every staged part as the draft has it. */
export function draftMatchesRead(draft: RedisDraft | null, state: RedisInspectorState | null) {
  const read = readOfDraft(draft, state);
  if (!draft || !read) return false;
  return [...draft.changes.values()].every((change) =>
    partMatches(change, read.state, read.payload, read.whole)
  );
}

/**
 * Whether a good read leaves some staged part not checked: no part on view differs, and
 * at least one is not on view or not comparable here, so Check them can read it on the server.
 */
export function draftUnchecked(draft: RedisDraft | null, state: RedisInspectorState | null) {
  const read = readOfDraft(draft, state);
  if (!draft || !read) return false;
  let unseen = false;
  for (const change of draft.changes.values()) {
    const now = nowOf(change, read);
    if (now === undefined || now === OPAQUE) unseen = true;
    else if (!partMatches(change, read.state, read.payload, read.whole)) return false;
  }
  return unseen;
}

/** Whether a good read of the draft's key is on view, so Keep my changes can run. */
export function canRebase(draft: RedisDraft | null, state: RedisInspectorState | null): boolean {
  return readOfDraft(draft, state) !== null;
}

/**
 * The value each staged part has now, by the change's ID, for the parts the read shows with
 * another value than the change was made from: the staged line says it, so the
 * user sees what Keep my changes writes over. Null is a part the other client deleted.
 */
export function changedParts(
  draft: RedisDraft | null,
  state: RedisInspectorState | null
): ReadonlyMap<string, string | null> {
  const out = new Map<string, string | null>();
  const read = readOfDraft(draft, state);
  if (!draft || !read) return out;
  for (const [id, change] of draft.changes) {
    const now = nowOf(change, read);
    if (now === undefined || now === OPAQUE) continue;
    // A list of another length moved its items: the value at the index is another item's, so
    // it is not shown as this item's value now.
    if (change.kind === 'list-set' && read.state.fact?.size?.count !== change.length) continue;
    if (!partMatches(change, read.state, read.payload, read.whole)) out.set(id, now);
  }
  return out;
}

export const KEEP_WAIT_TEXT = 'Wait until the key is read again.';
export const KEEP_REFRESH_TEXT = 'Refresh the key first.';
export const KEEP_TYPE_TEXT = 'This key is now of another type. Your changes cannot apply to it.';
/** A list item has no name, so a changed list cannot tell where an edited item went. */
export const KEEP_LIST_TEXT =
  'Another client changed this list, so its items may have moved. Discard the changes and edit again.';
/** An add whose part another client added: Apply refuses it too (PART_EXISTS). */
export const KEEP_EXISTS_TEXT =
  'A field or member you add is now in the key. Discard that change and edit the value instead.';
export const keepUnseenText = (count: number) =>
  `${count === 1 ? '1 edited value is' : `${count} edited values are`} not on view. Load more to show ${count === 1 ? 'it' : 'them'}, then try again.`;
/** A part on view that is cut or not text: the console can write it. */
export const keepOpaqueText = (count: number) =>
  `${count === 1 ? '1 edited value' : `${count} edited values`} cannot be compared in this view. Copy the draft and run it in a console, or discard the changes.`;

/**
 * The draft with each part's `before` taken from the read after a conflict, or why not.
 * A change the new value makes moot goes: a delete of a part that is gone, a set add of a member
 * that is there, and an edit to the value the key now holds. A list item that changed, and an add
 * of a field or a scored member that another client added, are refused.
 * Nothing is written.
 */
export function rebasedDraft(
  draft: RedisDraft,
  state: RedisInspectorState | null
): RedisDraft | string {
  if (
    state?.base64 === draft.key &&
    state.phase === 'done' &&
    (state.answer === 'changed' || (state.type ?? state.fact?.type) !== draft.expect)
  ) {
    return KEEP_TYPE_TEXT;
  }
  const read = readOfDraft(draft, state);
  if (!read) return KEEP_WAIT_TEXT;
  const changes = new Map<string, RedisStagedChange>();
  let unseen = 0;
  let opaque = 0;
  for (const [id, change] of draft.changes) {
    if (change.kind === 'list-set' && read.state.fact?.size?.count !== change.length) {
      return KEEP_LIST_TEXT;
    }
    const now = nowOf(change, read);
    if (now === undefined) {
      unseen++;
      continue;
    }
    if (now === OPAQUE) {
      opaque++;
      continue;
    }
    const next = rebasedChange(change, now);
    if (typeof next === 'string') return next;
    if (next) changes.set(id, next);
  }
  if (opaque > 0) return keepOpaqueText(opaque);
  if (unseen > 0) return keepUnseenText(unseen);
  return { ...draft, changes };
}

/**
 * One change against the part's value now: the change, null when the new value makes it moot, or
 * why it cannot apply.
 */
function rebasedChange(
  change: RedisStagedChange,
  now: string | null
): RedisStagedChange | null | string {
  switch (change.kind) {
    case 'hash-set':
      if (now === change.after) return null;
      // An add stays an add: over a field another client added, Apply refuses it.
      if (change.before === null && now !== null) return KEEP_EXISTS_TEXT;
      return { ...change, before: now };
    case 'hash-delete':
      return now === null ? null : { ...change, before: now };
    case 'list-set':
      // Items have no name: an item that changed may be another item now, also when
      // it holds the user's value, so it is never dropped as done.
      return now === change.before ? change : KEEP_LIST_TEXT;
    case 'set-add':
      return now === null ? change : null;
    case 'set-remove':
    case 'stream-delete':
      return now === null ? null : change;
    case 'zset-set': {
      const before = now === null ? null : textOfBase64(now);
      if (before === change.after) return null;
      if (change.before === null && before !== null) return KEEP_EXISTS_TEXT;
      return { ...change, before };
    }
    case 'zset-remove':
      return now === null ? null : { ...change, before: textOfBase64(now) };
    case 'stream-add':
      return change;
    case 'value-set':
      return now === null || now === change.after ? null : { ...change, before: now };
  }
}
