/**
 * Import keys: the JSON lines file Export keys writes (a header, a line per key, a summary; no
 * summary is refused). `skip` writes a key only when its name is free (WATCH, EXISTS, then the
 * block); `replace` writes every key with `UNLINK` first inside its block, so old and new never
 * mix, and always asks a review with the count it may replace. Each key is one MULTI block with its
 * TTL (relative, `PEXPIRE`), so a key never lands without it; a `ttlMs` of 0 expired at export and
 * counts as `expired`. Stop acts between keys.
 */
import type { RedisExportEnd } from './redisKeysExport';

export type RedisImportMode = 'skip' | 'replace';

/** The most bytes of one line of the file. */
export const RD_IMPORT_LINE_BYTES = 64 * 1024 * 1024;
/** The longest an import runs. */
export const RD_IMPORT_TIME_MS = 4 * 60 * 60 * 1000;

/** How each key of the file ended. */
const REDIS_IMPORT_COUNTS = [
  'written',
  'replaced',
  'existed',
  'expired',
  'invalid',
  'conflict',
  'denied',
  'unsupported',
  'failed'
] as const;
export type RedisImportCount = (typeof REDIS_IMPORT_COUNTS)[number];

export function noImportCounts(): Record<RedisImportCount, number> {
  return {
    written: 0,
    replaced: 0,
    existed: 0,
    expired: 0,
    invalid: 0,
    conflict: 0,
    denied: 0,
    unsupported: 0,
    failed: 0
  };
}

/** How the run ended: every line, a Stop, the time limit, or an error that stops the server's writes. */
export type RedisImportEnd = 'complete' | 'stopped' | 'time' | 'serverStop';

/** The lines the run keeps of each kind of fault, at most this many. */
export const RD_IMPORT_KEPT_LINES = 5;

/** The kinds of fault whose first lines the run keeps: a line not valid, or a key not written. */
export const REDIS_IMPORT_FAULTS = ['invalid', 'denied', 'unsupported', 'failed'] as const;
export type RedisImportFault = (typeof REDIS_IMPORT_FAULTS)[number];

/** One kept line: its number and its reason (a reason code, or the server's prefix); no text. */
interface RedisImportLineFault {
  line: number;
  reason: string;
}
export type RedisImportLines = Record<RedisImportFault, RedisImportLineFault[]>;

export const noImportLines = (): RedisImportLines => ({
  invalid: [],
  denied: [],
  unsupported: [],
  failed: []
});

/** Why a line was not valid, in words; a code not listed shows as it is. */
const INVALID_WORDS: Record<string, string> = {
  utf8: 'not UTF-8',
  tooLong: 'over 64 MiB',
  json: 'not JSON',
  shape: 'not a key line',
  bytes: 'bad text or base64',
  type: 'an unknown type',
  ttl: 'a bad TTL',
  empty: 'an empty value',
  score: 'a bad score',
  entryId: 'stream IDs out of order',
  document: 'a JSON value that does not parse'
};

/** What happened to the keys of each count: the words for one, then for more. */
const COUNT_WORDS: Record<Exclude<RedisImportCount, 'written' | 'replaced'>, [string, string]> = {
  existed: ['existed and was kept', 'existed and were kept'],
  expired: ['had run out at export time', 'had run out at export time'],
  invalid: ['was not valid', 'were not valid'],
  conflict: [
    'was made by another client during the import',
    'were made by another client during the import'
  ],
  // One word for each kind, in the count and its lines: a refused key and a key
  // that needs a module were never written; a key that failed inside EXEC may be in part.
  denied: [
    'was not written, because the server refused it (NOPERM)',
    'were not written, because the server refused them (NOPERM)'
  ],
  unsupported: [
    'was not written, because it needs the JSON module',
    'were not written, because they need the JSON module'
  ],
  failed: [
    'failed on the server, and may be written in part',
    'failed on the server, and may be written in part'
  ]
};

const keys = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'key' : 'keys'}`;
const lines = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'line' : 'lines'}`;

/** "7, 9 and 12": a list in words. */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * The kept lines of one kind after its count: ": line 7 (not UTF-8)", ": lines 12 and 30", or ":
 * the first 5 on lines ..." when there are more. A refused key's line has no reason: the count
 * says NOPERM once.
 */
function placesText(kind: RedisImportFault, total: number, kept: readonly RedisImportLineFault[]) {
  if (kept.length === 0) return '';
  const items = kept.map((one) =>
    kind === 'invalid'
      ? `${one.line} (${INVALID_WORDS[one.reason] ?? one.reason})`
      : kind === 'failed'
        ? `${one.line} (${one.reason})`
        : String(one.line)
  );
  const first = total > kept.length ? `the first ${kept.length} on ` : '';
  return `: ${first}${kept.length === 1 ? 'line' : 'lines'} ${listText(items)}`;
}

/** One count in words, with its kept lines for a fault. */
function countText(
  why: keyof typeof COUNT_WORDS,
  n: number,
  kept: RedisImportLines | undefined
): string {
  const places =
    kept && (REDIS_IMPORT_FAULTS as readonly string[]).includes(why)
      ? placesText(why as RedisImportFault, n, kept[why as RedisImportFault])
      : '';
  return `${why === 'invalid' ? lines(n) : keys(n)} ${COUNT_WORDS[why][n === 1 ? 0 : 1]}${places}.`;
}

/**
 * The faults in words with their lines, for the Stop toast too: the lines that
 * were not valid and the keys that were not written, each with its first lines.
 */
export function importFaultsText(
  counts: Record<RedisImportCount, number>,
  kept: RedisImportLines
): string {
  return REDIS_IMPORT_FAULTS.filter((why) => counts[why] > 0)
    .map((why) => ` ${countText(why, counts[why], kept)}`)
    .join('');
}

/** The summary in words, such as "120 keys written, 3 of them replaced. 2 keys existed and were kept." */
export function importSummaryText(
  counts: Record<RedisImportCount, number>,
  ended: RedisImportEnd,
  kept?: RedisImportLines
): string {
  const parts = [
    `${keys(counts.written)} written${counts.replaced > 0 ? `, ${counts.replaced.toLocaleString('en-US')} of them replaced` : ''}.`
  ];
  for (const why of Object.keys(COUNT_WORDS) as (keyof typeof COUNT_WORDS)[]) {
    const n = counts[why];
    if (n > 0) parts.push(countText(why, n, kept));
  }
  if (ended === 'stopped') parts.push('Stopped: the rest of the file was not read.');
  if (ended === 'time') parts.push('The import reached its time limit.');
  if (ended === 'serverStop') parts.push('The server stopped taking writes.');
  return parts.join(' ');
}

/** What `redisImport.preview` answers: the file's facts and a sample, with no server read. */
export interface RedisImportPreview {
  fileName: string;
  bytes: number;
  server: 'redis' | 'valkey';
  database: number;
  /** The keys the file's summary says it holds. */
  keys: number;
  /** The file's own end: an export that stopped early holds part of a database. */
  ended: RedisExportEnd;
  sample: { key: string; type: string; ttlMs: string | null }[];
  write: 'allowed' | 'read-only';
  /** The profile asks for every write: the window asks before a skip too. */
  writeProtected: boolean;
}

/** What `redisImport.prepare` answers: the review of the import, with its token. */
export interface RedisImportReview {
  token: string;
  expiresAt: number;
  mode: RedisImportMode;
  /** The key lines the file holds. */
  keys: number;
  /** The keys of the file that exist now, replace mode only; `part` when the count stopped early. */
  existing: number;
  /** The keys whose EXISTS the server refused: they may exist too. */
  unknown: number;
  /** The prefix of the first refusal of EXISTS, such as NOPERM; null when none was refused. */
  refusal: string | null;
  /** The key lines the count read: every one, or the first ones of a `part` count. */
  checked: number;
  counted: 'all' | 'part';
  reasons: string[];
  reasonLabels: string[];
  writeProtected: boolean;
  connectionName: string;
  database: number;
}
