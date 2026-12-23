/**
 * The Redis kind of the export window: Export keys of one database to a JSON lines file.
 * The window keeps its file picker,
 * its progress and its close-while-running rule; this part holds the key pattern, the key type,
 * the key limit, the words and the route's input.
 */
import { computed, signal } from '@kontsedal/olas-core';
import { patternProblem, typeProblem } from '@renderer/features/redis/browser/redisBrowser.scan';
import { RD_EXPORT } from '@shared/providers/redis/redisLimits';

/** What opens the window for a Redis database. */
export interface RedisExportKind {
  database: number;
  /** The key browser's pattern, or `*` from the tree. */
  pattern: string;
  /** The key browser's type filter, or '' for any type. */
  type: string;
  /** Where the user opened it, for the log row. */
  source: 'sidebar' | 'tab';
}

/** The note under the form: what the file holds and what it leaves out. */
export const REDIS_EXPORT_NOTE =
  'Writes one key a line as JSON, with each value’s exact bytes, its time to live, zset scores and stream IDs. Keys of other types and keys over 32 MiB are left out. Hash field expiry times and stream groups are not exported. The file holds your data as it is, so keep it safe.';

/** The words of a module type the export cannot write. */
export const TYPE_NOT_EXPORTED_TEXT =
  'Export keys writes string, hash, list, set, zset, stream and JSON keys. Choose one of them, or Any type.';

/** The words of a key limit that is not a whole number from 1 to 1,000,000. */
export const MAX_KEYS_TEXT = 'Enter a whole number from 1 to 1,000,000, or leave it empty.';

/** The key types, as the key browser's filter lists them. */
const TYPES = [
  { value: '', label: 'Any type' },
  { value: 'string', label: 'string' },
  { value: 'hash', label: 'hash' },
  { value: 'list', label: 'list' },
  { value: 'set', label: 'set' },
  { value: 'zset', label: 'zset' },
  { value: 'stream', label: 'stream' },
  { value: 'ReJSON-RL', label: 'JSON' }
];

/** The type options, with the tab's own module type when it is not one of the list. */
export function redisTypeOptions(type: string): { value: string; label: string }[] {
  return TYPES.some((one) => one.value === type) ? TYPES : [...TYPES, { value: type, label: type }];
}

/** Why the key limit cannot go to the server, or null; empty is no limit. */
export function maxKeysProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return /^[1-9][0-9]*$/.test(trimmed) && Number(trimmed) <= RD_EXPORT.maxKeys
    ? null
    : MAX_KEYS_TEXT;
}

/** The base name the save dialog offers: `<profile>-db<N>-keys`, safe for a file name. */
export function redisExportFileName(profileName: string, database: number): string {
  // A control character is as unsafe as a reserved one.
  const printable = Array.from(profileName, (char) => (char < ' ' ? '-' : char)).join('');
  const safe =
    printable
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/-+/g, '-')
      .trim()
      .replace(/^-+|-+$/g, '') || 'redis';
  return `${safe}-db${database}-keys`;
}

export function redisExportFields(kind: RedisExportKind | undefined) {
  const pattern = signal(kind?.pattern || '*');
  const type = signal(kind?.type ?? '');
  const maxKeys = signal('');
  const patternError = computed(() => patternProblem(pattern.value));
  // A module's type is a scan filter in the browser, but no key of it can be written.
  const typeError = computed(
    () =>
      typeProblem(type.value) ??
      (TYPES.some((one) => one.value === type.value) ? null : TYPE_NOT_EXPORTED_TEXT)
  );
  const maxKeysError = computed(() => maxKeysProblem(maxKeys.value));
  const typeOptions = computed(() => redisTypeOptions(kind?.type ?? ''));
  const valid = computed(
    () => patternError.value === null && typeError.value === null && maxKeysError.value === null
  );
  return { pattern, type, maxKeys, patternError, typeError, maxKeysError, typeOptions, valid };
}

/** The route's input of one export. */
export function redisExportInput(
  kind: RedisExportKind,
  fields: { pattern: string; type: string; maxKeys: string },
  connectionId: string,
  grant: string,
  operationId: string
) {
  const maxKeys = fields.maxKeys.trim();
  return {
    connectionId,
    database: kind.database,
    pattern: fields.pattern,
    ...(fields.type === '' ? {} : { type: fields.type }),
    ...(maxKeys === '' ? {} : { maxKeys: Number(maxKeys) }),
    grant,
    operationId,
    source: kind.source
  };
}
