/**
 * The key inspector's open edit form: which action, on which row, its values and a refused Stage's
 * words. The toolbar opens adds and whole-value edits and the row menu its row's action, so the
 * state lives here; a fieldless action (a delete) stages at once. A row's form closes when another
 * row is selected; an add form stays, and Add Entry adds a pair on `addPair`. A form whose action
 * turned off (after a path read) hides, and another key closes it. Row menu items are off with the
 * reason: the key may not be written, the draft applies or is stale, a key action runs, or the cell
 * is binary or cut.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { GridSelection } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { ResultTarget } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import type { ActionMenuRow, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type { TabularPayload } from '@shared/providers/tabular';
import { KEY_BUSY_TEXT } from '../keyActions/redisBrowser.keyWrites';
import type { RedisInspectorState } from './redisBrowser.inspector';
import { type RedisDraftStale, type RedisStagedChange, staleEditText } from './redisInspector.edit';
import {
  editActionsOf,
  pairFields,
  type RedisEditAction,
  type RedisEditField,
  type RedisEditValues
} from './redisInspector.editActions';
import {
  allCrlf,
  CARRIAGE_RETURN_TEXT,
  OFF_PAGE_TEXT,
  textBoxChangesCr
} from './redisInspector.editRules';

export const DRAFT_BUSY_TEXT = 'Wait until the changes are applied.';

/** A delete whose confirm outlived its read (Stage edits off). */
export const READ_AGAIN_DELETE_TEXT =
  'The key was read again while the question was open. Nothing was deleted.';

/** The form that shows: its action as the key on view has it now. */
export interface RedisEditFormOpen {
  /** Its `fields` hold the pairs the form added. */
  action: RedisEditAction;
  values: RedisEditValues;
  /** The row the form edits; null for an add or a whole-value edit. */
  row: number | null;
  /** Why the last Stage was refused, or null. */
  error: string | null;
  /** A form with a text box takes the value area; a one-line form is a row under the toolbar. */
  layout: 'area' | 'row';
}

export interface RedisEditForm {
  readonly opened: ReadSignal<RedisEditFormOpen | null>;
  /** Why an action with no form, such as a delete, did not stage, while no form is open. */
  readonly refused: ReadSignal<string | null>;
  /** Why no edit action runs now, or null. */
  readonly locked: ReadSignal<string | null>;
  /**
   * Opens the form of an action; a row action of `row`, a value action with null. A row's Edit
   * Value, Edit Item or Edit Score opens the cell editor on its cell instead. The form opens
   * only for a row off the page; another refusal of the cell editor shows in `refused`. A value
   * with a carriage return that a text box would change opens no form.
   */
  open(id: string, row: number | null): void;
  setValue(name: RedisEditField['name'], text: string): void;
  /** Adds a field and value pair to a form whose action takes pairs (Add Entry). */
  addPair(): void;
  /** Stages the form's change: the form closes, or it shows why not. */
  submit(): void;
  /** The action of the key on view, as the menu and the form find it, or null. */
  actionAt(id: string, row: number | null): RedisEditAction | null;
  /**
   * Stages an action's change with these values, as the form's Stage does: the lock, then
   * `make`, then the draft's stage. Null, or why not. The cell editor stages through it.
   */
  stageValues(id: string, row: number | null, values: RedisEditValues): string | null;
  cancel(): void;
  /** The row edits of a cell's or a row's menu; none for the other targets. */
  sectionsFor(target: ResultTarget): ActionMenuSection[];
}

interface Raw {
  id: string;
  row: number | null;
  key: string;
  values: RedisEditValues;
  error: string | null;
  /** The field and value pairs of an action that takes pairs; 1 for the others. */
  pairs: number;
}

/** The action with the pairs its form added after its own fields. */
function withPairs(action: RedisEditAction, pairs: number): RedisEditAction {
  if (!action.pairs || pairs < 2) return action;
  const more = Array.from({ length: pairs - 1 }, (_, at) => pairFields(at + 2)).flat();
  return { ...action, fields: [...action.fields, ...more] };
}

/** A start value longer than this takes the value area; a shorter one edits in a row. */
export const AREA_FORM_CHARS = 200;

/**
 * A start value that needs the value area: it has a line break or is long. A short value, such as
 * a counter, edits in a compact form under the toolbar: the area form would give a 16-byte
 * number half the screen. The layout is fixed when the form opens, so typing a line
 * break does not move the form.
 */
export const isLongText = (text: string) => text.includes('\n') || text.length > AREA_FORM_CHARS;

/**
 * A row action that takes a part away, in red. A staged one asks for no confirm; with Stage edits
 * off it asks first (`confirmStage`).
 */
const DANGER_IDS = new Set(['delete', 'remove']);

export function createRedisEditForm(
  ctx: Ctx,
  inputs: {
    state: ReadSignal<RedisInspectorState | null>;
    payload: ReadSignal<TabularPayload | null>;
    /** The value table's key: a menu of another table opens nothing. */
    resultKey: ReadSignal<string | null>;
    /** Only to close a row's form when another row is selected. */
    selection: ReadSignal<GridSelection | null>;
    /** Why the key on view takes no change (`keyEditRefusal`), or null. */
    refusal: ReadSignal<string | null>;
    draftBusy: ReadSignal<boolean>;
    stale: ReadSignal<RedisDraftStale | null>;
    keyBusy: ReadSignal<boolean>;
    /** Stages a change: null, or why not. */
    stage(change: RedisStagedChange): string | null;
    /**
     * Why no edit starts while a direct write or the read after it runs (Stage edits off), or
     * null (`redisInspector.direct.ts`).
     */
    directLock?: ReadSignal<string | null>;
    /** The confirm of a delete that writes at once (Stage edits off), or null when it stages. */
    confirmStage?(change: RedisStagedChange): Promise<boolean> | null;
    /**
     * Opens the cell editor on the row's edited cell: null when it opened, else why not.
     * Only a row off the page (`OFF_PAGE_TEXT`) opens the form instead.
     */
    openInCell?(row: number): string | null;
  }
): RedisEditForm {
  const raw = signal<Raw | null>(null);
  const refusedRaw = signal<{ key: string; text: string } | null>(null);
  const locked = computed(() => {
    const direct = inputs.directLock?.value ?? null;
    if (direct !== null) return direct;
    if (inputs.draftBusy.value) return DRAFT_BUSY_TEXT;
    if (inputs.stale.value !== null) return staleEditText(inputs.stale.value);
    return inputs.keyBusy.value ? KEY_BUSY_TEXT : null;
  });
  const actionsAt = (row: number | null, read: <T>(one: ReadSignal<T>) => T) =>
    editActionsOf(read(inputs.state), read(inputs.payload), row, read(inputs.refusal));
  const peek = <T>(one: ReadSignal<T>) => one.peek();
  const value = <T>(one: ReadSignal<T>) => one.value;

  // Another key closes the form, so it does not come back when the user returns to the key.
  ctx.effect(() => {
    const key = inputs.state.value?.base64;
    if (raw.peek() && raw.peek()?.key !== key) raw.set(null);
    if (refusedRaw.peek() && refusedRaw.peek()?.key !== key) refusedRaw.set(null);
  });

  const opened = computed<RedisEditFormOpen | null>(() => {
    const now = raw.value;
    if (!now || now.key !== inputs.state.value?.base64) return null;
    const action = actionsAt(now.row, value).find((one) => one.id === now.id);
    if (!action || action.disabled !== null) return null;
    // A row's form stages that row only: another selected row closes it. With
    // no row selected the menu's row is the one.
    const selection = inputs.selection.value;
    const other =
      selection !== null &&
      !(selection.rows.size === 1 && now.row !== null && selection.rows.has(now.row));
    if (action.scope === 'row' && other) return null;
    return {
      action: withPairs(action, now.pairs),
      values: now.values,
      row: now.row,
      error: now.error,
      layout: action.fields.some((field) => field.multiline && isLongText(field.initial))
        ? 'area'
        : 'row'
    };
  });

  /** Stages an action's change; the words of why not, or null. */
  function stageOf(action: RedisEditAction, values: RedisEditValues): string | null {
    const change = action.make(values);
    return 'refusal' in change ? change.refusal : inputs.stage(change);
  }

  function open(id: string, row: number | null): void {
    refusedRaw.set(null);
    const state = inputs.state.peek();
    const action = actionsAt(row, peek).find((one) => one.id === id);
    if (!state || !action || action.disabled !== null || locked.peek() !== null) return;
    const refuse = (text: string) => {
      raw.set(null);
      refusedRaw.set({ key: state.base64, text });
    };
    // A row's edit of one value edits in its cell. The cell editor's refusal shows, and
    // only a row off the page takes the form.
    if (action.scope === 'row' && action.id === 'edit' && row !== null && inputs.openInCell) {
      const refused = inputs.openInCell(row);
      if (refused === null) {
        raw.set(null);
        return;
      }
      if (refused !== OFF_PAGE_TEXT) {
        refuse(refused);
        return;
      }
    }
    if (action.fields.length === 0) {
      raw.set(null);
      // A delete that writes at once asks first (Stage edits off).
      const change = action.make({});
      const asking = 'refusal' in change ? null : (inputs.confirmStage?.(change) ?? null);
      if (asking) {
        // The question awaited: a new read can have put another part in the row.
        const shown = inputs.payload.peek();
        void asking.then((ok) => {
          if (!ok) return;
          const refused =
            inputs.payload.peek() === shown && inputs.state.peek()?.base64 === state.base64
              ? stageOf(action, {})
              : READ_AGAIN_DELETE_TEXT;
          if (refused) refuse(refused);
        });
        return;
      }
      const refused = stageOf(action, {});
      if (refused) refuse(refused);
      return;
    }
    // A text box turns a carriage return into a line break, so the form would change bytes.
    if (action.fields.some((field) => field.multiline && textBoxChangesCr(field.initial))) {
      refuse(CARRIAGE_RETURN_TEXT);
      return;
    }
    raw.set({
      id,
      row,
      key: state.base64,
      values: Object.fromEntries(action.fields.map((field) => [field.name, field.initial])),
      error: null,
      pairs: 1
    });
  }

  return {
    opened,
    refused: computed(() => {
      const now = refusedRaw.value;
      return now && now.key === inputs.state.value?.base64 && raw.value === null ? now.text : null;
    }),
    locked,
    open,
    setValue(name, text) {
      const now = raw.peek();
      if (!now) return;
      // A value whose line breaks are all CRLF keeps them: a text box gives LF.
      const field = opened.peek()?.action.fields.find((one) => one.name === name);
      const next = field && allCrlf(field.initial) ? text.replace(/\r?\n/g, '\r\n') : text;
      raw.set({ ...now, values: { ...now.values, [name]: next }, error: null });
    },
    addPair() {
      const now = raw.peek();
      if (!now || !opened.peek()?.action.pairs) return;
      const n = now.pairs + 1;
      const values = { ...now.values, [`field.${n}`]: '', [`value.${n}`]: '' };
      raw.set({ ...now, values, pairs: n, error: null });
    },
    submit() {
      const form = opened.peek();
      const now = raw.peek();
      if (!form || !now) return;
      const refused = stageOf(form.action, form.values);
      raw.set(refused ? { ...now, error: refused } : null);
    },
    cancel() {
      raw.set(null);
      refusedRaw.set(null);
    },
    actionAt: (id, row) => actionsAt(row, peek).find((one) => one.id === id) ?? null,
    stageValues(id, row, values) {
      const lock = locked.peek();
      if (lock !== null) return lock;
      const action = actionsAt(row, peek).find((one) => one.id === id);
      if (!action) return inputs.refusal.peek() ?? 'This edit is not offered here.';
      return action.disabled ?? stageOf(action, values);
    },
    sectionsFor(target) {
      const row = target.rowIndex;
      if ((target.kind !== 'cell' && target.kind !== 'row') || row === undefined) return [];
      if (target.operationId !== inputs.resultKey.peek()) return [];
      // A key the tab may not write shows its rows off with the key's refusal, as the SQL grid's
      // edit rows on a read-only connection. The click opens nothing then.
      const refusal = inputs.refusal.peek();
      const lock = locked.peek();
      const items = editActionsOf(inputs.state.peek(), inputs.payload.peek(), row, null)
        .filter((action) => action.scope === 'row')
        .map((action): ActionMenuRow => {
          const why = refusal ?? action.disabled ?? lock;
          const danger = DANGER_IDS.has(action.id);
          return {
            id: `redis.edit.${action.id}`,
            label: action.label,
            icon: danger ? 'delete' : 'edit',
            ...(danger ? { danger: true } : {}),
            ...(why === null ? {} : { disabled: true, disabledReason: why }),
            // The menu stays open over a read: a row of another table opens nothing. The rows
            // are built once, so a key that turned read-only since says why, in
            // the toast a refused key action uses.
            onClick: () => {
              if (inputs.resultKey.peek() !== target.operationId) return;
              const now = inputs.refusal.peek() ?? locked.peek();
              if (now !== null) ctx.deps.toast.error(`${action.label} is off. ${now}`);
              else open(action.id, row);
            }
          };
        });
      return items.length > 0 ? [{ id: 'redis-edit', items }] : [];
    }
  };
}
