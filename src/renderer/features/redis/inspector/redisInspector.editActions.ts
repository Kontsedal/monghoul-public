/**
 * The inspector's edit actions: for the key on view and a row of its table, each action's label,
 * why it is off, the fields its form asks and the change it stages. Pure: the edit form and the row
 * menu use them, and the cases test them with no view.
 *
 * - hash: Edit Value and Delete Field of the row's field, Add Field.
 * - list: Edit Item of the row's item.
 * - set: Add Member, Remove Member of the row's member.
 * - zset: Edit Score and Remove Member of the row's member, Add Member.
 * - stream: Add Entry (the ID `*` by default, and a field and value pair that the form can add
 *   more of), Delete Entry of the row's entry.
 * - string and JSON: Edit Value of the whole value; a JSON document edits pretty-printed and is
 *   written compact.
 *
 * An action of a row is in that row's menu; an add and a whole-value edit are in the toolbar.
 */
import { isRedisEntryId, isRedisScore, SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { compactJsonText, prettyJsonText } from '../values/redisJsonText';
import { joinChunks } from '../values/redisValue.bytes';
import type { RedisInspectorState } from './redisBrowser.inspector';
import type { RedisStagedChange } from './redisInspector.edit';
import {
  base64OfText,
  CARRIAGE_RETURN_TEXT,
  CUT_EDIT_TEXT,
  cellText,
  EDIT_VALUE_BYTES,
  editTypeOf,
  LARGE_EDIT_TEXT,
  PART_EDIT_TEXT,
  textBoxChangesCr
} from './redisInspector.editRules';

/** The name of a form field. A stream entry's second and later pairs are `field.2`, `value.2`. */
export type RedisEditName =
  'value' | 'field' | 'member' | 'score' | 'id' | `field.${number}` | `value.${number}`;

/** The values of an action's form, by field name. */
export type RedisEditValues = Readonly<Partial<Record<RedisEditName, string>>>;

export interface RedisEditField {
  name: keyof RedisEditValues;
  label: string;
  initial: string;
  /** A long or multi-line value takes a text box. */
  multiline?: boolean;
}

export interface RedisEditAction {
  id: string;
  label: string;
  /**
   * Where the action is: a `row` action acts on one row and is in the row's menu, a `value`
   * action is a button in the value toolbar.
   */
  scope: 'value' | 'row';
  /** Why the action is off, for its `title`, or null. */
  disabled: string | null;
  /** The fields its form asks; none stages at once (a delete). */
  fields: RedisEditField[];
  /** The form can add a field and value pair (`pairFields`): a stream entry. */
  pairs?: boolean;
  /** The change of the form's values, or why not. */
  make(values: RedisEditValues): RedisStagedChange | { refusal: string };
}

export const NO_ROW_TEXT = 'Select one row first.';
export const FIELD_EXISTS_TEXT = 'This field exists. Select it and use Edit Value.';
export const MEMBER_EXISTS_TEXT = 'This member is in the set.';
export const SCORED_EXISTS_TEXT = 'This member is in the set. Select it and use Edit Score.';
export const NO_LENGTH_TEXT = 'The length of this list is not read. Refresh the key.';
export const SAME_TEXT = 'Nothing changed.';
export const JSON_TEXT = 'This is not valid JSON.';
/**
 * An add with an empty name or member: Redis takes both, but an empty one is most often a Stage
 * with nothing typed, so every add refuses it, as New Key and Rename refuse an empty key name.
 */
export const FIELD_NAME_TEXT = 'A field needs a name.';
export const EMPTY_MEMBER_TEXT = 'A member cannot be empty.';
export const ENTRY_FIELD_TEXT = 'An entry needs a field.';

/** The fields of the `n`th field and value pair of a stream entry, from the second on. */
export function pairFields(n: number): RedisEditField[] {
  return [
    { name: `field.${n}`, label: `Field ${n}`, initial: '' },
    { name: `value.${n}`, label: `Value ${n}`, initial: '', multiline: true }
  ];
}

/**
 * The field and value pairs of an Add Entry form, in order, or why not. A later pair with no
 * field and no value is left out; a value with no field is refused.
 */
function entryPairs(values: RedisEditValues): [string, string][] | { refusal: string } {
  const first = values.field ?? '';
  if (first === '') return { refusal: ENTRY_FIELD_TEXT };
  const pairs: [string, string][] = [[first, values.value ?? '']];
  for (let n = 2; values[`field.${n}`] !== undefined; n++) {
    const field = values[`field.${n}`] ?? '';
    const text = values[`value.${n}`] ?? '';
    if (field === '' && text === '') continue;
    if (field === '') return { refusal: FIELD_NAME_TEXT };
    pairs.push([field, text]);
  }
  return pairs;
}

const column = (payload: TabularPayload | null, name: string) =>
  payload?.columns.findIndex((one) => one.name === name) ?? -1;

/** Whether a loaded row holds `text` in a column: an add of a part on view is an edit. */
function loaded(payload: TabularPayload | null, name: string, text: string): boolean {
  const at = column(payload, name);
  return at >= 0 && (payload?.rows.some((one) => one[at] === text) ?? false);
}

/** The selected row's cell of a column, or undefined. */
function cellOf(
  payload: TabularPayload | null,
  row: number | null,
  name: string
): SqlCell | undefined {
  const at = column(payload, name);
  return row === null || at < 0 ? undefined : payload?.rows[row]?.[at];
}

/** An action whose cells must be plain text: off with the first refusal. */
function needs(
  cells: (SqlCell | undefined)[],
  row: number | null
): { texts: string[] } | { disabled: string } {
  if (row === null) return { disabled: NO_ROW_TEXT };
  const texts: string[] = [];
  for (const cell of cells) {
    const text = cellText(cell);
    if ('refusal' in text) return { disabled: text.refusal };
    texts.push(text.text);
  }
  return { texts };
}

const off = (
  id: string,
  label: string,
  disabled: string,
  scope: RedisEditAction['scope'] = 'row'
): RedisEditAction => ({
  id,
  label,
  scope,
  disabled,
  fields: [],
  make: () => ({ refusal: disabled })
});

/** The edit actions of the key on view and a row of its table, or none when no edit is allowed. */
export function editActionsOf(
  state: RedisInspectorState | null,
  payload: TabularPayload | null,
  row: number | null,
  refusal: string | null
): RedisEditAction[] {
  const type = editTypeOf(state?.type ?? state?.fact?.type);
  if (!state || type === null || refusal !== null) return [];
  const value = (text: string) => base64OfText(text);
  switch (type) {
    case 'hash': {
      const picked = needs([cellOf(payload, row, 'field'), cellOf(payload, row, 'value')], row);
      const [field = '', now = ''] = 'texts' in picked ? picked.texts : [];
      return [
        'disabled' in picked
          ? off('edit', 'Edit Value', picked.disabled)
          : {
              id: 'edit',
              label: 'Edit Value',
              scope: 'row',
              disabled: null,
              fields: [
                { name: 'value', label: `Value of ${field}`, initial: now, multiline: true }
              ],
              make: (values) =>
                values.value === now
                  ? { refusal: SAME_TEXT }
                  : {
                      kind: 'hash-set',
                      field: value(field),
                      before: value(now),
                      after: value(values.value ?? '')
                    }
            },
        'disabled' in picked
          ? off('delete', 'Delete Field', picked.disabled)
          : {
              id: 'delete',
              label: 'Delete Field',
              scope: 'row',
              disabled: null,
              fields: [],
              make: () => ({ kind: 'hash-delete', field: value(field), before: value(now) })
            },
        {
          id: 'add',
          label: 'Add Field',
          scope: 'value',
          disabled: null,
          fields: [
            { name: 'field', label: 'Field', initial: '' },
            { name: 'value', label: 'Value', initial: '', multiline: true }
          ],
          make: (values) => {
            const name = values.field ?? '';
            if (name === '') return { refusal: FIELD_NAME_TEXT };
            if (loaded(payload, 'field', name)) return { refusal: FIELD_EXISTS_TEXT };
            return {
              kind: 'hash-set',
              field: value(name),
              before: null,
              after: value(values.value ?? '')
            };
          }
        }
      ];
    }
    case 'list': {
      const picked = needs([cellOf(payload, row, 'index'), cellOf(payload, row, 'value')], row);
      if ('disabled' in picked) return [off('edit', 'Edit Item', picked.disabled)];
      const [index = '', now = ''] = picked.texts;
      // The check compares LLEN with the length on view, so an unknown length stages nothing.
      const length = state.fact?.size?.count;
      if (length === undefined) return [off('edit', 'Edit Item', NO_LENGTH_TEXT)];
      return [
        {
          id: 'edit',
          label: 'Edit Item',
          scope: 'row',
          disabled: null,
          fields: [{ name: 'value', label: `Item ${index}`, initial: now, multiline: true }],
          make: (values) =>
            values.value === now
              ? { refusal: SAME_TEXT }
              : {
                  kind: 'list-set',
                  index,
                  length,
                  before: value(now),
                  after: value(values.value ?? '')
                }
        }
      ];
    }
    case 'set': {
      const picked = needs([cellOf(payload, row, 'member')], row);
      return [
        {
          id: 'add',
          label: 'Add Member',
          scope: 'value',
          disabled: null,
          fields: [{ name: 'member', label: 'Member', initial: '' }],
          make: (values) => {
            const member = values.member ?? '';
            if (member === '') return { refusal: EMPTY_MEMBER_TEXT };
            return loaded(payload, 'member', member)
              ? { refusal: MEMBER_EXISTS_TEXT }
              : { kind: 'set-add', member: value(member) };
          }
        },
        'disabled' in picked
          ? off('remove', 'Remove Member', picked.disabled)
          : {
              id: 'remove',
              label: 'Remove Member',
              scope: 'row',
              disabled: null,
              fields: [],
              make: () => ({ kind: 'set-remove', member: value(picked.texts[0] ?? '') })
            }
      ];
    }
    case 'zset': {
      const picked = needs([cellOf(payload, row, 'member'), cellOf(payload, row, 'score')], row);
      const [member = '', score = ''] = 'texts' in picked ? picked.texts : [];
      const scored = (text: string) => (isRedisScore(text) ? null : SCORE_TEXT);
      return [
        'disabled' in picked
          ? off('edit', 'Edit Score', picked.disabled)
          : {
              id: 'edit',
              label: 'Edit Score',
              scope: 'row',
              disabled: null,
              fields: [{ name: 'score', label: `Score of ${member}`, initial: score }],
              make: (values) => {
                const next = values.score ?? '';
                if (next === score) return { refusal: SAME_TEXT };
                const bad = scored(next);
                return bad
                  ? { refusal: bad }
                  : { kind: 'zset-set', member: value(member), before: score, after: next };
              }
            },
        {
          id: 'add',
          label: 'Add Member',
          scope: 'value',
          disabled: null,
          fields: [
            { name: 'member', label: 'Member', initial: '' },
            { name: 'score', label: 'Score', initial: '0' }
          ],
          make: (values) => {
            if ((values.member ?? '') === '') return { refusal: EMPTY_MEMBER_TEXT };
            if (loaded(payload, 'member', values.member ?? ''))
              return { refusal: SCORED_EXISTS_TEXT };
            const bad = scored(values.score ?? '');
            return bad
              ? { refusal: bad }
              : {
                  kind: 'zset-set',
                  member: value(values.member ?? ''),
                  before: null,
                  after: values.score ?? ''
                };
          }
        },
        'disabled' in picked
          ? off('remove', 'Remove Member', picked.disabled)
          : {
              id: 'remove',
              label: 'Remove Member',
              scope: 'row',
              disabled: null,
              fields: [],
              make: () => ({ kind: 'zset-remove', member: value(member), before: score })
            }
      ];
    }
    case 'stream': {
      const id = cellOf(payload, row, 'id');
      return [
        {
          id: 'add',
          label: 'Add Entry',
          scope: 'value',
          disabled: null,
          fields: [
            { name: 'id', label: 'Entry ID', initial: '*' },
            { name: 'field', label: 'Field', initial: '' },
            { name: 'value', label: 'Value', initial: '', multiline: true }
          ],
          pairs: true,
          make: (values) => {
            const entry = values.id ?? '*';
            if (!isRedisEntryId(entry))
              return { refusal: 'An entry ID is *, or two numbers such as 1700000000000-0.' };
            const pairs = entryPairs(values);
            if ('refusal' in pairs) return pairs;
            return {
              kind: 'stream-add',
              id: entry,
              fields: pairs.map(([field, text]): [string, string] => [value(field), value(text)])
            };
          }
        },
        typeof id === 'string'
          ? {
              id: 'delete',
              label: 'Delete Entry',
              scope: 'row',
              disabled: null,
              fields: [],
              make: () => ({ kind: 'stream-delete', id })
            }
          : off('delete', 'Delete Entry', NO_ROW_TEXT)
      ];
    }
    case 'string':
    case 'json': {
      const now = wholeValueOf(state, type);
      if ('disabled' in now) return [off('edit', 'Edit Value', now.disabled, 'value')];
      // A JSON document edits pretty-printed, so it opens in the value area with a line a key.
      // It is written compact: RedisJSON keeps no white space, so the indent changes nothing.
      const initial = type === 'json' ? prettyJsonText(now.text) : now.text;
      return [
        {
          id: 'edit',
          label: 'Edit Value',
          scope: 'value',
          disabled: null,
          fields: [{ name: 'value', label: 'Value', initial, multiline: true }],
          make: (values) => {
            const next = values.value ?? '';
            if (type !== 'json') {
              return next === now.text
                ? { refusal: SAME_TEXT }
                : { kind: 'value-set', before: now.base64, after: value(next) };
            }
            try {
              JSON.parse(next);
            } catch {
              return { refusal: JSON_TEXT };
            }
            const compact = compactJsonText(next);
            if (compact === compactJsonText(now.text)) return { refusal: SAME_TEXT };
            return { kind: 'value-set', before: now.base64, after: value(compact) };
          }
        }
      ];
    }
  }
}

/** The whole text of a string or a JSON document on view, with its exact bytes, or why not. */
export function wholeValueOf(
  state: RedisInspectorState,
  type: 'string' | 'json'
): { text: string; base64: string } | { disabled: string } {
  let bytes: Uint8Array | null = null;
  if (type === 'string' && state.value?.shape === 'string') {
    if (state.page?.next !== null && state.page?.next !== undefined)
      return { disabled: LARGE_EDIT_TEXT };
    bytes = joinChunks(state.value.chunks);
  } else if (type === 'json' && state.value?.shape === 'reply') {
    if (state.path !== undefined) return { disabled: PART_EDIT_TEXT };
    const reply = state.value.reply;
    if (reply.kind !== 'bulk') return { disabled: PART_EDIT_TEXT };
    bytes = Uint8Array.from(atob(reply.bytes.base64), (char) => char.charCodeAt(0));
    // A document cut at the cell bound is no whole value.
    if (reply.bytes.size !== bytes.length) return { disabled: CUT_EDIT_TEXT };
  }
  if (!bytes) return { disabled: PART_EDIT_TEXT };
  if (bytes.length >= EDIT_VALUE_BYTES) return { disabled: LARGE_EDIT_TEXT };
  let text: string;
  try {
    // A leading BOM is part of the value: a decode that drops it writes 3 bytes less.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { disabled: 'Binary value. Edit it in the console.' };
  }
  // The form's text box would turn a carriage return into a line break.
  if (textBoxChangesCr(text)) return { disabled: CARRIAGE_RETURN_TEXT };
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { text, base64: btoa(binary) };
}
