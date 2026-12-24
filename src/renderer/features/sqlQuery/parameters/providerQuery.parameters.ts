/**
 * A draft's query parameters: the fields the strip above the
 * editor shows, the values it saves, and the values a run still needs.
 *
 * - **The fields** are the names the text uses (`parametersOf`, the shared scan, 150 ms after the
 *   last edit): PostgreSQL's `$1`, ClickHouse's `{name:Type}`, once each, in the order of first
 *   use. Each has its saved value, or none when the user has entered nothing; NULL is a value.
 * - **A value** saves with the request through the draft's lane, as the text does. An entry whose
 *   name left the text goes at the next value edit. The limits hold at the edit: a value over them
 *   is refused with the reason, and nothing saves.
 * - **A run** asks first which values the statement it would run is missing; the sidecar checks
 *   again, so a second window or an old client is safe.
 * - **The types from the server**: `describe` asks the sidecar when the user focuses
 *   the strip, for a PostgreSQL text that uses a `$n`. The answer names the target it read: the
 *   connection, the profile revision, the database and the schema. It is taken
 *   only when that is still the draft's target and the text is unchanged, and it shows only while
 *   the connection, the revision, the database, the schema and the editor's text stay the same: an
 *   edit drops it at once, before the 150 ms scan. It is never saved: the request keeps
 *   `typeOid` null, so no digest of an assistant's review changes.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { SqlOffsets } from '@renderer/editor/sql/sqlEditorState';
import {
  SQL_PARAMETER_BYTES,
  SQL_PARAMETERS_BYTES,
  SQL_PARAMETERS_MAX
} from '@shared/providers/sql/sqlLimits';
import {
  type ParameterDialect,
  parametersOf,
  uniqueParameters
} from '@shared/providers/sql/sqlParameters';
import type {
  SqlParameterType,
  SqlParameterTypes,
  SqlParameterTypesAnswer
} from '@shared/providers/sql/sqlParameterTypes';
import type { SqlParameter, SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { RunTarget } from '../providerQuery.runTarget';

/** The scan waits this long after the last edit, so a large text is not read on each key. */
export const PARAMETER_SCAN_DEBOUNCE_MS = 150;

/** ClickHouse's longest parameter name the request schema takes. */
const CLICKHOUSE_NAME_MAX = 128;

export const PARAMETER_REFUSED_TITLE = 'Could not keep the value';
export const VALUES_MISSING_TITLE = 'A value is missing';
export const nameTooLongText = (max: number) =>
  `This name is longer than ${max} characters, so it takes no value. Use a shorter name.`;
export const numberTooHighText = (max: number) =>
  `A query takes the numbers $1 to $${max}, so this one takes no value.`;
/** SQLite's largest `?N` (its default `SQLITE_MAX_VARIABLE_NUMBER` is 32766; the schema takes 999). */
const SQLITE_NUMBER_MAX = 999;

export const NUL_VALUE_TEXT = 'A PostgreSQL value cannot hold the NUL character.';

/**
 * Why `name` takes no value, as the request schema refuses it: a
 * PostgreSQL number over the limit, a ClickHouse name over its length. A saved list with such a
 * name would fail every later save of the draft.
 */
function refusalOf(dialect: ParameterDialect, name: string): string | undefined {
  if (dialect === 'clickhouse') {
    return name.length > CLICKHOUSE_NAME_MAX ? nameTooLongText(CLICKHOUSE_NAME_MAX) : undefined;
  }
  // SQLite's names as the request schema takes them: `?1` to `?999`, a name of 128 characters.
  if (dialect === 'sqlite') {
    if (name.length > CLICKHOUSE_NAME_MAX) return nameTooLongText(CLICKHOUSE_NAME_MAX);
    return name.startsWith('?') && Number(name.slice(1)) > SQLITE_NUMBER_MAX
      ? numberTooHighText(SQLITE_NUMBER_MAX)
      : undefined;
  }
  return Number(name) > SQL_PARAMETERS_MAX ? numberTooHighText(SQL_PARAMETERS_MAX) : undefined;
}

export interface ParameterField {
  name: string;
  /** `$1` on PostgreSQL; the name on ClickHouse; the placeholder as written on SQLite. */
  label: string;
  /** The engine whose rules the field's type follows. */
  dialect: ParameterDialect;
  type: string | null;
  /** Other types the text gives the same name. */
  otherTypes: string[];
  /** The saved value; null is NULL; undefined when the user entered nothing. */
  value: string | null | undefined;
  /** Whether NULL fits: any PostgreSQL value, a ClickHouse `Nullable` type. */
  nullable: boolean;
  /** Why the field takes no value. */
  refusal?: string;
  /** The type the server told. */
  described?: SqlParameterType;
  /** Why the server could not tell the type. */
  unknownType?: string;
}

export interface ParameterInputs {
  request: ReadSignal<SqlRequest | null>;
  offsets: ReadSignal<SqlOffsets | undefined>;
  runTarget: ReadSignal<RunTarget>;
  /** Saves a changed request through the lane. */
  change(next: SqlRequest): void;
  /** Puts the focus back in the tab's SQL editor. */
  focusEditor(): void;
  /**
   * The server's types of the parameters of `text` (`providerTabs.describeParameters`), after the
   * draft's waiting save, so the sidecar reads the target the window shows.
   */
  describe?(text: string): Promise<SqlParameterTypesAnswer>;
  /** The draft's connection and its profile revision, which a describe's answer must match. */
  target?: ReadSignal<{ connectionId: string | undefined; revision: number | undefined }>;
}

const dialectOf = (request: SqlRequest | null): ParameterDialect =>
  request?.providerId === 'clickhouse' || request?.providerId === 'sqlite'
    ? request.providerId
    : 'postgresql';
const labelOf = (dialect: ParameterDialect, name: string) =>
  dialect === 'postgresql' ? `$${name}` : name;

/** The saved entry of `name`: by name, or by place in a list with no names (PostgreSQL). */
function entryOf(parameters: readonly SqlParameter[], name: string): SqlParameter | undefined {
  if (parameters.some((parameter) => parameter.name != null)) {
    return parameters.find((parameter) => parameter.name === name);
  }
  return parameters[Number(name) - 1];
}

/** The names `text` uses, once each, in the order of first use. */
const namesOf = (text: string, dialect: ParameterDialect) =>
  uniqueParameters(parametersOf(text, dialect)).map((field) => field.name);

const utf8Bytes = (text: string | null) => new TextEncoder().encode(text ?? '').length;

/** What a describe's answer holds for: connection, revision, database, schema and text. */
const describeKey = (
  target: { connectionId: string | undefined; revision: number | undefined } | undefined,
  request: SqlRequest,
  text: string
) =>
  [
    target?.connectionId ?? '',
    target?.revision ?? '',
    request.database,
    request.schema ?? '',
    text
  ].join('\u0000');

export function createProviderParameters(ctx: Ctx, inputs: ParameterInputs) {
  const scanned = signal(inputs.request.peek()?.text ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The first record scans at once, so the strip shows with the tab and the editor does not move
  // down 150 ms later. Only an edit waits.
  let loaded = inputs.request.peek() !== null;
  ctx.effect(() => {
    const request = inputs.request.value;
    const text = request?.text ?? '';
    if (timer !== undefined) clearTimeout(timer);
    if (!loaded && request) {
      loaded = true;
      scanned.set(text);
      return;
    }
    timer = setTimeout(() => scanned.set(text), PARAMETER_SCAN_DEBOUNCE_MS);
  });
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
  });

  /** The last describe's answer and the key it holds for. */
  const described = signal<{ key: string; answer: SqlParameterTypes } | null>(null);
  /** The key of the describe in flight: a second focus does not ask again. */
  let describing: string | null = null;

  const fields = computed<ParameterField[]>(() => {
    const request = inputs.request.value;
    const dialect = dialectOf(request);
    const saved = request?.parameters ?? [];
    const types = described.value;
    // The editor's text, not the scanned one: an edit drops the answer at once.
    const answer =
      request && types?.key === describeKey(inputs.target?.value, request, request.text)
        ? types.answer
        : null;
    return uniqueParameters(parametersOf(scanned.value, dialect)).map((field) => {
      const entry = entryOf(saved, field.name);
      const refusal = refusalOf(dialect, field.name);
      const type = answer?.state === 'described' ? answer.types[field.name] : undefined;
      const unknown = answer?.state === 'described' ? answer.unknown[field.name] : undefined;
      return {
        name: field.name,
        label: labelOf(dialect, field.name),
        dialect,
        type: field.type,
        otherTypes: field.otherTypes,
        value: entry === undefined ? undefined : entry.text,
        // Any PostgreSQL or SQLite value may be NULL; a ClickHouse one only in a Nullable type.
        nullable:
          dialect !== 'clickhouse' ||
          /^(?:LowCardinality\s*\(\s*)?Nullable\s*\(/i.test(field.type ?? ''),
        ...(refusal ? { refusal } : {}),
        ...(type ? { described: type } : {}),
        ...(unknown ? { unknownType: unknown } : {})
      };
    });
  });

  /**
   * Ask the server for the types of the text's parameters: PostgreSQL only, and only
   * when the text uses a `$n`. The sidecar keeps its answers, so a second focus costs no server
   * work. A failure leaves the fields with the text's types.
   */
  async function describe(): Promise<void> {
    const request = inputs.request.peek();
    if (!request || !inputs.describe || dialectOf(request) !== 'postgresql') return;
    const text = request.text;
    if (parametersOf(text, 'postgresql').length === 0) return;
    const key = describeKey(inputs.target?.peek(), request, text);
    if (describing === key) return;
    describing = key;
    try {
      const { target, ...answer } = await inputs.describe(text);
      const now = inputs.request.peek();
      const shown = inputs.target?.peek();
      // Only an answer for the target and the text the draft has now.
      const same =
        now !== null &&
        now.text === text &&
        now.database === target.database &&
        now.schema === target.schema &&
        (shown === undefined ||
          (shown.connectionId === target.connectionId &&
            (shown.revision === undefined || shown.revision === target.revision)));
      if (!disposed && same) {
        described.set({ key: describeKey(shown, now, text), answer });
      }
    } catch {
      // No types: the fields keep the ones the text gives.
    } finally {
      if (describing === key) describing = null;
    }
  }

  /** The field the strip puts the focus in: a run asked for its value. */
  const focusRequest = signal<{ name: string; at: number } | null>(null);
  let asks = 0;

  /** The next list: named entries of the names the text uses, with `name` set or cleared. */
  function nextList(
    name: string,
    value: string | null | undefined,
    text?: string
  ): SqlParameter[] | string {
    const current = inputs.request.peek();
    if (!current) return [];
    const dialect = dialectOf(current);
    // A name the schema refuses keeps no entry, so the draft's saves go on.
    const used = namesOf(text ?? current.text, dialect).filter(
      (each) => refusalOf(dialect, each) === undefined
    );
    const list: SqlParameter[] = [];
    for (const each of used) {
      const text = each === name ? value : entryOf(current.parameters, each)?.text;
      if (text !== undefined) list.push({ name: each, typeOid: null, text });
    }
    if (list.length > SQL_PARAMETERS_MAX) {
      return `A query takes at most ${SQL_PARAMETERS_MAX} parameter values.`;
    }
    if (dialect === 'postgresql' && list.some((parameter) => parameter.text?.includes('\0'))) {
      return NUL_VALUE_TEXT;
    }
    if (list.some((parameter) => utf8Bytes(parameter.text) > SQL_PARAMETER_BYTES)) {
      return `A value takes at most ${SQL_PARAMETER_BYTES / 1024} KiB.`;
    }
    const total = list.reduce((sum, parameter) => sum + utf8Bytes(parameter.text), 0);
    if (total > SQL_PARAMETERS_BYTES) {
      return `The values of a query take at most ${SQL_PARAMETERS_BYTES / 1024} KiB in all.`;
    }
    return list;
  }

  function save(
    name: string,
    value: string | null | undefined,
    text?: string,
    quiet = false
  ): boolean {
    const current = inputs.request.peek();
    if (!current) return false;
    const next = nextList(name, value, text);
    if (typeof next === 'string') {
      if (!quiet) ctx.deps.toast.warning(PARAMETER_REFUSED_TITLE, { detail: next });
      return false;
    }
    inputs.change({ ...current, parameters: next });
    return true;
  }

  /** The text Run would send now, or of `range`. */
  function runText(range?: { startUtf16: number; endUtf16: number }): string {
    const text = inputs.request.peek()?.text ?? '';
    if (range) return text.slice(range.startUtf16, range.endUtf16);
    const target = inputs.runTarget.peek();
    if (target.kind === 'statement') return text.slice(target.startUtf16, target.endUtf16);
    const offsets = inputs.offsets.peek();
    if (target.kind === 'selection' && offsets) {
      return text.slice(
        Math.min(offsets.selectionStart, offsets.selectionEnd),
        Math.max(offsets.selectionStart, offsets.selectionEnd)
      );
    }
    return text;
  }

  return {
    fields,
    focusRequest,
    /**
     * Save `value` for `name`; false when a limit refused it. `text`, when given, is the editor
     * text that names it, before the editor's change reaches the request (click-to-filter).
     */
    setValue: (
      name: string,
      value: string | null,
      text?: string,
      options?: { quiet?: boolean }
    ): boolean => save(name, value, text, options?.quiet === true),
    /** Forget the value of `name`: the field shows nothing entered. */
    unset: (name: string): boolean => save(name, undefined),
    /** The fields the run would send with no value: of `range`, or of what Run takes now. */
    missingFor(range?: {
      startUtf16: number;
      endUtf16: number;
    }): { name: string; label: string }[] {
      const request = inputs.request.peek();
      if (!request) return [];
      const dialect = dialectOf(request);
      // A refused name is not missing: the run goes on, and the sidecar says why.
      return namesOf(runText(range), dialect)
        .filter(
          (name) =>
            refusalOf(dialect, name) === undefined &&
            entryOf(request.parameters, name) === undefined
        )
        .map((name) => ({ name, label: labelOf(dialect, name) }));
    },
    /** The user focused the strip: ask the server for the types. */
    describe,
    /** Escape in a field: the focus goes back to the SQL editor. */
    leave(): void {
      inputs.focusEditor();
    },
    /** Ask the strip to put the focus in the field of `name`. */
    requestFocus(name: string): void {
      asks += 1;
      focusRequest.set({ name, at: asks });
    }
  };
}

export type ProviderParameters = ReturnType<typeof createProviderParameters>;
