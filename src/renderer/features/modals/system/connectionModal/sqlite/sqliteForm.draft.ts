/**
 * The SQLite connection form's draft and its rules. Pure.
 *
 * The file is a choice, never a typed path: Open file and New file put the dialog's path
 * and grant here, and the request sends the grant only. An edit starts with the saved path and no
 * grant, which the request sends as `file: null` (keep the saved file).
 */

import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type { SqliteConfigInput } from '@shared/providers/sqlite/sqliteConfig';
import { SQLITE_QUERY_TIMEOUT_MS } from '@shared/providers/sqlite/sqliteLimits';
import type {
  SqliteProfileRequest,
  SqliteProfileView
} from '@shared/providers/sqlite/sqliteProfile';

/** The chosen file: the dialog's path and grant, or the saved file (no grant). */
export interface SqliteFileDraft {
  path: string;
  /** The dialog's grant; null for the saved file of an edit. */
  grant: string | null;
  intent: 'open' | 'create' | 'saved';
}

export interface SqliteDraft {
  name: string;
  color: string;
  file: SqliteFileDraft | null;
  accessMode: 'read-only' | 'read-write';
  queryTimeoutSeconds: string;
  resultCap: string;
  storeResultDocs: 'on' | 'off';
  autoRunOnOpen: boolean;
  /** Stage grid edits in a draft that Apply writes; on by default. */
  stageEdits: boolean;
  writeProtection: boolean;
}

export type SqliteFormErrors = Partial<
  Record<'name' | 'file' | 'queryTimeoutSeconds' | 'resultCap', string>
>;

/** The file's error when none is chosen. */
export const SQLITE_FILE_MISSING = 'Choose a database file, or create a new one.';

/** A new form's draft, or the edited profile's; a Database type switch carries the name and color. */
export function seedSqliteDraft(
  view: SqliteProfileView | undefined,
  carry?: { name: string; color: string }
): SqliteDraft {
  if (view) {
    const { config, settings } = view;
    return {
      name: view.name,
      color: view.color ?? '',
      file: { path: config.path, grant: null, intent: 'saved' },
      accessMode: config.accessMode,
      queryTimeoutSeconds: String(config.queryTimeoutMs / 1000),
      resultCap: String(config.resultCap),
      storeResultDocs: settings.storeResultDocs,
      autoRunOnOpen: config.autoRunOnOpen !== false,
      stageEdits: config.stageEdits !== false,
      writeProtection: settings.writeProtection
    };
  }
  return {
    name: carry?.name ?? '',
    color: carry?.color ?? '',
    file: null,
    accessMode: 'read-write',
    queryTimeoutSeconds: String(SQLITE_QUERY_TIMEOUT_MS.default / 1000),
    resultCap: '1000',
    storeResultDocs: 'on',
    autoRunOnOpen: true,
    stageEdits: true,
    writeProtection: false
  };
}

/** A whole number in `[min, max]`, or null. */
function wholeIn(text: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= min && value <= max ? value : null;
}

/** The draft's errors; empty when it can be tested and saved. */
export function validateSqliteDraft(draft: SqliteDraft): SqliteFormErrors {
  const errors: SqliteFormErrors = {};
  if (draft.name.includes('\u0000')) errors.name = 'The name must not contain a NUL character.';
  if (!draft.file) errors.file = SQLITE_FILE_MISSING;
  const timeout = SQLITE_QUERY_TIMEOUT_MS;
  if (wholeIn(draft.queryTimeoutSeconds, timeout.min / 1000, timeout.max / 1000) === null) {
    errors.queryTimeoutSeconds = `Enter a whole number from ${timeout.min / 1000} to ${timeout.max / 1000}.`;
  }
  if (wholeIn(draft.resultCap, SQL_RESULT_CAP.min, SQL_RESULT_CAP.max) === null) {
    errors.resultCap = `Enter a whole number from ${SQL_RESULT_CAP.min} to ${SQL_RESULT_CAP.max}.`;
  }
  return errors;
}

/** The base name of a path with no extension: `shop` for `C:\data\shop.db`. */
export function fileBaseName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** The typed name, or the file's base name made unique among `taken`. */
export function sqliteNameOf(draft: SqliteDraft, taken: ReadonlySet<string>): string {
  const typed = draft.name.trim();
  if (typed !== '') return typed;
  const base = draft.file ? fileBaseName(draft.file.path) || 'SQLite' : 'SQLite';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The request `create`, `update` and `testSqlite` take. Assumes a valid draft. */
export function sqliteRequestOf(draft: SqliteDraft, name: string): SqliteProfileRequest {
  const config: SqliteConfigInput = {
    version: 1,
    queryTimeoutMs: Number(draft.queryTimeoutSeconds.trim()) * 1000,
    resultCap: Number(draft.resultCap.trim()),
    accessMode: draft.accessMode,
    // Run on open: only an explicit off is stored.
    ...(draft.autoRunOnOpen ? {} : { autoRunOnOpen: false }),
    // Stage edits: only an explicit off is stored.
    ...(draft.stageEdits ? {} : { stageEdits: false })
  };
  const file = draft.file;
  return {
    providerId: 'sqlite',
    name,
    color: draft.color === '' ? null : draft.color,
    storeResultDocs: draft.storeResultDocs,
    writeProtection: { enabled: draft.writeProtection },
    config,
    file:
      file && file.grant !== null && file.intent !== 'saved'
        ? { grant: file.grant, intent: file.intent }
        : null
  };
}

/** What a Test reads: a change of any of these makes an earlier answer stale. */
export function sqliteFingerprintOf(draft: SqliteDraft): string {
  return JSON.stringify([
    draft.file?.path ?? null,
    draft.file?.intent ?? null,
    draft.accessMode,
    draft.queryTimeoutSeconds
  ]);
}

/** A field other than the name and the color differs from the seed (a Database type switch asks). */
export function sqliteEngineFieldsChanged(draft: SqliteDraft, seeded: SqliteDraft): boolean {
  const { name: _n, color: _c, ...rest } = draft;
  const { name: _sn, color: _sc, ...seededRest } = seeded;
  return JSON.stringify(rest) !== JSON.stringify(seededRest);
}

/** Only the name or the color changed: the save is a display save, which keeps the revision. */
export function sqliteDisplayOnly(draft: SqliteDraft, seeded: SqliteDraft): boolean {
  return !sqliteEngineFieldsChanged(draft, seeded);
}
