/**
 * The key inspector's value grid cell editor: the Redis adapter for the grid's edit seam
 * (`GridEdit`), so the SQL grid's anchored editor draws over Redis cells, staging through the edit
 * form's own path (`stageValues`), with the same checks and refusals.
 * - Editable: a hash field's value, a list item, a sorted set member's score; names, members,
 *   indexes and stream entries say why not.
 * - The key's refusal, the action's (binary, cut, large) and the lock (draft applying or stale, a
 *   key action running) open nothing; a refused Stage keeps the editor open with the reason.
 * - The text is the staged value, else the read one; unchanged text stages nothing, and the read
 *   value unstages the part.
 * - Tab stages, then opens the same column on the next editable row; staged values and deletes are
 *   marked.
 * - A new read or another key closes the edit, with a toast if it held typed text.
 * - With stage edits off (`redisInspector.direct.ts`), the word is Save, no edit opens while the
 *   write and reread run, and Tab's next cell opens when the read lands.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type {
  ActiveCell,
  CellEdit,
  CellMark
} from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import { needsArea } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import type { RedisInspectorState } from './redisBrowser.inspector';
import type { RedisDraft, RedisStagedChange } from './redisInspector.edit';
import type { RedisEditForm } from './redisInspector.editForm';
import {
  allCrlf,
  base64OfText,
  CARRIAGE_RETURN_TEXT,
  editTypeOf,
  OFF_PAGE_TEXT,
  PART_EDIT_TEXT,
  type RedisEditType,
  textBoxChangesCr,
  textOfBase64
} from './redisInspector.editRules';

export const FIELD_NAME_TEXT = 'A field name is not edited. Add a field and delete this one.';
export const MEMBER_NAME_TEXT = 'A member is not edited. Add a member and remove this one.';
export const ENTRY_TEXT = 'A stream entry is not edited. Add an entry and delete this one.';
export const CELL_TEXT = 'This cell is not edited here. Use the console.';
export const STAGED_DELETE_TEXT = 'This row is staged for removal. Remove that change first.';
/**
 * Why a typed edit closed: the key was read again, another key was opened, or the details were
 * closed. The draft strip and FEATURES.md use the same words.
 */
export const READ_AGAIN_TEXT = 'The key was read again.';
export const KEY_LEFT_TEXT = 'Another key was opened.';
export const DETAILS_CLOSED_TEXT = 'The details were closed.';

/** The column a type edits in its cell, and the action's field that holds it. */
const EDITED: Partial<Record<RedisEditType, 'value' | 'score'>> = {
  hash: 'value',
  list: 'value',
  zset: 'score'
};

/** Why a cell of a column that is not edited opens nothing. */
function cellRefusal(type: RedisEditType, name: string | undefined): string {
  if (type === 'hash' && name === 'field') return FIELD_NAME_TEXT;
  if ((type === 'set' || type === 'zset') && name === 'member') return MEMBER_NAME_TEXT;
  if (type === 'stream') return ENTRY_TEXT;
  if (type === 'json') return PART_EDIT_TEXT;
  return CELL_TEXT;
}

/** An open cell edit, with the texts that `save` compares. */
interface RedisCellOpen extends CellEdit {
  /** The text the edit opened with. */
  startText: string;
  /** The read value of the cell. */
  readText: string;
  /** The draft's change of the part, by its id, when there is one. */
  stagedId: string | null;
  field: 'value' | 'score';
}

export interface RedisCellEditInputs {
  state: ReadSignal<RedisInspectorState | null>;
  /** The value table's rows. */
  payload: ReadSignal<TabularPayload | null>;
  /** The rows of the shown page, by their index in the payload. */
  pageIndexes: ReadSignal<readonly number[]>;
  draft: ReadSignal<RedisDraft | null>;
  /** Why the key on view takes no change, or null. */
  refusal: ReadSignal<string | null>;
  form: Pick<RedisEditForm, 'locked' | 'actionAt' | 'stageValues'>;
  unstage(id: string): void;
  /** The direct writes of Stage edits off: the word, and whether a write or its read runs. */
  direct?: { saves: ReadSignal<boolean>; locked: ReadSignal<string | null> };
}

export type RedisCellEdit = GridEdit & {
  /**
   * Opens the editor on the edited cell of a row: the menu's Edit Value. Null when it opened, else
   * why not; `OFF_PAGE_TEXT` for a row the page does not show.
   */
  openRow(row: number): string | null;
};

const DELETES = new Set(['hash-delete', 'set-remove', 'zset-remove', 'stream-delete']);

export function createRedisCellEdit(ctx: Ctx, inputs: RedisCellEditInputs): RedisCellEdit {
  const editing = signal<RedisCellOpen | null>(null);
  const none = signal(null);
  const verb = () => (inputs.direct?.saves.peek() ? 'saved' : 'staged');

  const typeNow = () => {
    const state = inputs.state.peek();
    return editTypeOf(state?.type ?? state?.fact?.type);
  };
  const nameOf = (columnId: string) =>
    inputs.payload.peek()?.columns.find((column) => column.id === columnId)?.name;
  const cellAt = (row: number, name: string): SqlCell | undefined => {
    const payload = inputs.payload.peek();
    const at = payload?.columns.findIndex((column) => column.name === name) ?? -1;
    return at < 0 ? undefined : payload?.rows[row]?.[at];
  };
  const textAt = (row: number, name: string) => {
    const cell = cellAt(row, name);
    return typeof cell === 'string' ? cell : null;
  };

  /** The draft's change of a row's part, for the key on view, with its id. */
  function stagedOf(row: number): [string, RedisStagedChange] | undefined {
    const draft = inputs.draft.peek();
    if (!draft || draft.key !== inputs.state.peek()?.base64) return undefined;
    const type = typeNow();
    const part =
      type === 'hash'
        ? textAt(row, 'field')
        : type === 'list'
          ? textAt(row, 'index')
          : type === 'set' || type === 'zset'
            ? textAt(row, 'member')
            : type === 'stream'
              ? textAt(row, 'id')
              : null;
    if (part === null) return undefined;
    const bytes = type === 'list' || type === 'stream' ? part : base64OfText(part);
    for (const entry of draft.changes) {
      const change = entry[1];
      const own =
        ((change.kind === 'hash-set' || change.kind === 'hash-delete') && change.field === bytes) ||
        (change.kind === 'list-set' && change.index === bytes) ||
        ((change.kind === 'set-add' ||
          change.kind === 'set-remove' ||
          change.kind === 'zset-set' ||
          change.kind === 'zset-remove') &&
          change.member === bytes) ||
        (change.kind === 'stream-delete' && change.id === bytes);
      if (own) return entry;
    }
    return undefined;
  }

  /** The new text a staged set gives the cell, or null. */
  const stagedText = (change: RedisStagedChange): string | null => {
    if (change.kind === 'hash-set' || change.kind === 'list-set') return textOfBase64(change.after);
    return change.kind === 'zset-set' ? change.after : null;
  };

  /** The edit a cell would open, or why it cannot. */
  function openOf(row: number, columnId: string): RedisCellOpen | string {
    const type = typeNow();
    const refusal = inputs.refusal.peek();
    if (refusal !== null || type === null) return refusal ?? 'This type has no edits.';
    const field = EDITED[type];
    const name = nameOf(columnId);
    if (!field || name !== field) return cellRefusal(type, name);
    const action = inputs.form.actionAt('edit', row);
    if (!action) return CELL_TEXT;
    if (action.disabled !== null) return action.disabled;
    const lock = inputs.form.locked.peek();
    if (lock !== null) return lock;
    // A staged delete refuses before the page, so the form of a row off the page does not replace
    // it either.
    const staged = stagedOf(row);
    if (staged && DELETES.has(staged[1].kind)) return STAGED_DELETE_TEXT;
    if (!inputs.pageIndexes.peek().includes(row)) return OFF_PAGE_TEXT;
    const readText = action.fields[0]?.initial ?? '';
    const text = (staged ? stagedText(staged[1]) : null) ?? readText;
    if (textBoxChangesCr(text)) return CARRIAGE_RETURN_TEXT;
    return {
      rowIndex: row,
      rowToken: String(row),
      columnId,
      label: action.fields[0]?.label ?? action.label,
      // The grid's header says only "value": the toolbar names the field.
      toolbarLabel: action.fields[0]?.label ?? action.label,
      type: '',
      kind: 'value',
      text,
      isBoolean: false,
      isJson: false,
      hasDefault: false,
      nullable: false,
      expanded: needsArea(text),
      ...(allCrlf(text) ? { crlf: true as const } : {}),
      caret: 'select',
      startText: text,
      readText,
      stagedId: staged?.[0] ?? null,
      field
    };
  }

  function start(
    row: number,
    columnId: string,
    opening: { seed?: string; caret?: 'select' | 'end' } = {}
  ): string | null {
    const open = openOf(row, columnId);
    if (typeof open === 'string') return open;
    // One edit at a time: an edit open on another cell stages first, and a refusal keeps it.
    const before = editing.peek();
    if (before !== null && (before.rowIndex !== row || before.columnId !== columnId)) {
      const refused = stageOpen(before);
      if (refused !== null) return refused;
    }
    const { seed } = opening;
    if (seed === undefined) {
      editing.set({ ...open, caret: opening.caret ?? 'select' });
      return null;
    }
    // A typed character replaces the text, so no carriage return of the old text stays.
    const { crlf: _crlf, ...rest } = open;
    editing.set({ ...rest, text: seed, expanded: needsArea(seed), caret: 'end' });
    return null;
  }

  function save(): boolean {
    const open = editing.peek();
    return open !== null && stageOpen(open) === null;
  }

  /** Stages the open edit and closes it: null, or why not, which the edit then shows. */
  function stageOpen(open: RedisCellOpen): string | null {
    if (open.text === open.startText) {
      editing.set(null);
      return null;
    }
    const lock = inputs.form.locked.peek();
    // The read value of a staged part takes the part back to its baseline.
    if (lock === null && open.text === open.readText && open.stagedId !== null) {
      inputs.unstage(open.stagedId);
      editing.set(null);
      return null;
    }
    const reason = inputs.form.stageValues('edit', open.rowIndex, { [open.field]: open.text });
    if (reason !== null) {
      editing.set({ ...open, error: reason });
      return reason;
    }
    editing.set(null);
    return null;
  }

  /** The part a row names (a field, an index, a member), which finds the row in a new read. */
  const partOf = (row: number): string | null => {
    const type = typeNow();
    const name =
      type === 'hash' ? 'field' : type === 'list' ? 'index' : type === 'zset' ? 'member' : null;
    return name === null ? null : textAt(row, name);
  };

  /** Tab and Shift+Tab: stage, then open the same column on the next editable row of the page. */
  function saveAndStep(step: 1 | -1): void {
    const open = editing.peek();
    if (!open || !save()) return;
    const rows = inputs.pageIndexes.peek();
    const next = rows[rows.indexOf(open.rowIndex) + step];
    // The save started a write: the next row's cell opens when the key is read again.
    if (inputs.direct?.locked.peek() && next !== undefined) {
      const part = partOf(next);
      if (part !== null) nextPart.set({ part, columnId: open.columnId });
      return;
    }
    for (let at = rows.indexOf(open.rowIndex) + step; at >= 0 && at < rows.length; at += step) {
      if (start(rows[at]!, open.columnId) === null) return;
    }
  }

  /** The row Tab moves to while a direct write runs, by its part. */
  const nextPart = signal<{ part: string; columnId: string } | null>(null);

  const closedNotStaged = (detail: string) =>
    ctx.deps.toast.error(`The open edit was closed and not ${verb()}`, { detail });

  // A new table or another key closes the open edit, because its row may now hold another part. A
  // typed text it drops is said in a toast. A page that no longer shows its row
  // stages it, as a click elsewhere does; a refused one closes, and a toast says why.
  let shownPayload = inputs.payload.peek();
  let shownKey = inputs.state.peek()?.base64;
  ctx.effect(() => {
    const rows = inputs.pageIndexes.value;
    const payload = inputs.payload.value;
    const key = inputs.state.value?.base64;
    if (payload !== shownPayload || key !== shownKey) {
      const why =
        key === shownKey
          ? READ_AGAIN_TEXT
          : key === undefined
            ? DETAILS_CLOSED_TEXT
            : KEY_LEFT_TEXT;
      shownPayload = payload;
      shownKey = key;
      const open = editing.peek();
      editing.set(null);
      if (open && open.text !== open.startText) {
        closedNotStaged(why);
      }
      return;
    }
    const open = editing.peek();
    if (!open || rows.includes(open.rowIndex)) return;
    const refused = stageOpen(open);
    if (refused === null) return;
    editing.set(null);
    closedNotStaged(refused);
  });

  // The row Tab moved to opens when the write and the read after it end. It runs after the effect
  // above, so a new read's close does not close it.
  ctx.effect(() => {
    const next = nextPart.value;
    if (next === null || inputs.direct?.locked.value) return;
    const payload = inputs.payload.value;
    nextPart.set(null);
    if (!payload || editing.peek() !== null) return;
    const row = inputs.pageIndexes.peek().find((at) => partOf(at) === next.part);
    if (row !== undefined) start(row, next.columnId);
  });

  // The cell under edit changes with the cell only, not with the text.
  const activeKey = computed(() => {
    const open = editing.value;
    return open ? `${open.rowIndex}\u0000${open.columnId}` : null;
  });
  const active = computed((): ActiveCell | null => {
    if (activeKey.value === null) return null;
    const open = editing.peek();
    return open ? { rowIndex: open.rowIndex, columnId: open.columnId, target: 'cell' } : null;
  });

  return {
    draft: inputs.draft,
    facts: inputs.payload,
    held: none,
    conflictToken: none,
    // Delete selected stays off: a row's delete is in its menu.
    canDelete: signal(false),
    deleteRows: () => false,
    active,
    editing,
    start,
    openRow(row) {
      const type = typeNow();
      const field = type ? EDITED[type] : undefined;
      const column = inputs.payload.peek()?.columns.find((one) => one.name === field);
      return column === undefined ? CELL_TEXT : start(row, column.id);
    },
    canEdit(columnId) {
      const type = typeNow();
      if (type === null || inputs.refusal.peek() !== null || inputs.form.locked.peek() !== null)
        return false;
      return EDITED[type] !== undefined && nameOf(columnId) === EDITED[type];
    },
    markOf(row, columnId): CellMark {
      const staged = stagedOf(row);
      if (!staged) return { deleted: false };
      const change = staged[1];
      if (DELETES.has(change.kind)) return { deleted: true };
      const text = stagedText(change);
      const type = typeNow();
      const own = type !== null && nameOf(columnId) === EDITED[type];
      return own && text !== null
        ? { deleted: false, staged: { kind: 'value', text } }
        : { deleted: false };
    },
    // A Redis value has one kind: the toolbar shows no type chip.
    setKind: () => {},
    setText(text, caret) {
      const open = editing.peek();
      if (!open) return;
      const { error: _error, ...rest } = open;
      const grows = !open.expanded && needsArea(text);
      editing.set({
        ...rest,
        text: open.crlf ? text.replace(/\r?\n/g, '\r\n') : text,
        expanded: open.expanded || grows,
        ...(grows ? { caret: caret ?? 'end' } : {})
      });
    },
    expand(caret) {
      const open = editing.peek();
      if (open && !open.expanded) editing.set({ ...open, expanded: true, caret: caret ?? 'end' });
    },
    save,
    // Save while an edit writes at once (Stage edits off), as MongoDB's editor says.
    commit: computed(() => (inputs.direct?.saves.value ? 'Save' : 'Stage')),
    saveAndNext: () => saveAndStep(1),
    saveAndPrevious: () => saveAndStep(-1),
    cancel: () => editing.set(null)
  };
}
