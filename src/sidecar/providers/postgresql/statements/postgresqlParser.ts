/**
 * The PostgreSQL parser adapter. `pgsql-parser` 18.4.10 re-exports `libpg-query` 18.3.0, whose
 * Emscripten glue starts the WASM at import from `__dirname`, which in a `bun build --compile`
 * binary is the build machine's path. The package is patched (`patches/libpg-query@18.3.0.patch`)
 * so that nothing loads at import. This module embeds the WASM with a `type: 'file'` import and
 * hands its bytes to `loadModule({ wasm })`, which builds every instance from them, a replacement
 * after a failed call too. The embedded path is `B:/~BUN/root/libpg-query-<hash>.wasm` on
 * Windows, `/$bunfs/root/…` elsewhere, and the `node_modules` file under `bun test`.
 *
 * The parser loads once, lazily; a failed load stays failed, every call answers
 * `PostgresParserUnavailableError`, and MongoDB stays usable. Only this module may import
 * `pgsql-parser` or `libpg-query` (a source check), because an earlier `parse()` would start the
 * stock load. It never connects. Locations come as UTF-8 byte offsets and a syntax error's
 * `cursorPosition` as a code point index; this module adds UTF-16 offsets for the editor.
 */
/// <reference path="./wasmAsset.d.ts" />
import { PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import wasmPath from 'libpg-query/wasm/libpg-query.wasm' with { type: 'file' };

export type ParserModule = typeof import('pgsql-parser');
type ParseResult = Awaited<ReturnType<ParserModule['parse']>>;
type RawStatement = NonNullable<ParseResult['stmts']>[number];

/** The parser could not load. The message names the cause's class only. */
export class PostgresParserUnavailableError extends Error {
  readonly code = PROVIDER_UNAVAILABLE;

  constructor(cause: unknown) {
    const kind = cause instanceof Error ? cause.name : typeof cause;
    super(
      `The PostgreSQL parser is unavailable (${PROVIDER_UNAVAILABLE}): it failed to load (${kind}).`
    );
    this.name = 'PostgresParserUnavailableError';
  }
}

/** The WASM path the build embedded. The PostgreSQL harness prints it. */
export const embeddedParserWasmPath: string = wasmPath;

/** The two inputs of a load. A test passes its own to reach the failure paths. */
export type ParserLoadParts = {
  readWasm(): Promise<ArrayBuffer>;
  importParser(): Promise<ParserModule>;
};

/**
 * What a load did. `fromBytes` is true when `loadModule` took the bytes `readWasm` read and
 * started the parser from them. The patched glue has no file load of its own at that point, so
 * the parser runs on those bytes. The harness and the packaged smoke check it.
 */
export type ParserLoadReport = { fromBytes: boolean; wasmBytes: number };

const EMBEDDED_PARTS: ParserLoadParts = {
  readWasm: () => Bun.file(wasmPath).arrayBuffer(),
  importParser: () => import('pgsql-parser')
};

async function load(parts: ParserLoadParts, report: ParserLoadReport): Promise<ParserModule> {
  const bytes = await parts.readWasm();
  report.wasmBytes = bytes.byteLength;
  const parser = await parts.importParser();
  // The glue compiles the bytes and starts an instance at once. Bytes that do not compile, or a
  // module that does not start, reject here.
  await parser.loadModule({ wasm: bytes });
  report.fromBytes = true;
  return parser;
}

/**
 * A loader that loads once: every call shares one promise, and a failed load answers
 * `PostgresParserUnavailableError` to every later call.
 */
export function createParserLoader(
  parts: ParserLoadParts,
  report: ParserLoadReport = { fromBytes: false, wasmBytes: 0 }
): () => Promise<ParserModule> {
  let loading: Promise<ParserModule> | undefined;
  return () => {
    loading ??= load(parts, report).catch((cause: unknown) => {
      throw new PostgresParserUnavailableError(cause);
    });
    return loading;
  };
}

/** What the embedded load did; read it after `loadPostgresParser()` settles. */
export const embeddedParserLoad: Readonly<ParserLoadReport> = { fromBytes: false, wasmBytes: 0 };

/** Loads the embedded parser once per process. */
export const loadPostgresParser: () => Promise<ParserModule> = createParserLoader(
  EMBEDDED_PARTS,
  embeddedParserLoad as ParserLoadReport
);

/**
 * A node of the parser's JSON tree, read field by field. libpg_query defines its shapes, and the
 * parser and classifier tests pin the fields read, so this one type stands for them.
 */
// biome-ignore lint/suspicious/noExplicitAny: libpg_query's AST is untyped JSON, read many levels deep
export type AstNode = any;

export type PostgresStatement = {
  /** The top node of the statement's AST, for example `SelectStmt`. */
  node: string;
  /** The statement's AST, as the pinned parser returns it. */
  stmt: NonNullable<RawStatement['stmt']>;
  /** Half-open UTF-8 byte range in the source. The `;` is outside it. */
  byteStart: number;
  byteEnd: number;
  /** The same range in UTF-16 code units. */
  startUtf16: number;
  endUtf16: number;
  /** The source text in the range. */
  text: string;
};

/**
 * The parse result. A failure's `message` can quote the source (for example `unterminated quoted
 * string at or near "'abc"`): it is for the editor, not for a log of bounded messages.
 */
export type PostgresParseOutcome =
  | { ok: true; statements: PostgresStatement[] }
  | { ok: false; message: string; positionUtf16: number | null };

/** The UTF-16 offset of a 0-based code point index in `text`. */
export function codePointToUtf16(text: string, codePoint: number): number {
  let utf16 = 0;
  for (let index = 0; index < codePoint && utf16 < text.length; index++) {
    const code = text.codePointAt(utf16) ?? 0;
    utf16 += code > 0xffff ? 2 : 1;
  }
  return utf16;
}

/** libpg_query reports "no position" as 0, so a position of 0 is also the start of the source. */
function errorPosition(error: unknown, sql: string): number | null {
  const details = (error as { sqlDetails?: { cursorPosition?: unknown } }).sqlDetails;
  const position = details?.cursorPosition;
  return typeof position === 'number' && position >= 0 ? codePointToUtf16(sql, position) : null;
}

export const TOO_DEEP_MESSAGE = 'The SQL text is nested too deeply to parse.';

/**
 * The parser's C code calls itself once for each level of the tree, on the engine's native stack.
 * A tree that is too deep throws the engine's RangeError. `libpg-query` 18.3 wraps it in a
 * `SqlError` whose `cause` is that RangeError, and starts a fresh instance for the next call. The
 * depth it takes depends on the platform: about 5 700 terms of `1+1+...` on macOS arm64, and more
 * on Linux x86_64, where CI parsed 7 500.
 */
function isStackOverflow(error: unknown): boolean {
  const overflow = (value: unknown) =>
    value instanceof RangeError && /call stack/i.test(value.message);
  return overflow(error) || (error instanceof Error && overflow(error.cause));
}

/** An unpaired UTF-16 surrogate, which has no UTF-8 form. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Splits `sql` into parsed statements. A syntax error answers `ok: false` with the error's
 * position; the adapter never guesses a substring. Empty or comment-only source answers no
 * statements.
 *
 * Two kinds of text are refused before the parser sees them. A NUL character ends
 * the parser's C string, so the text after it would not be parsed, and PostgreSQL refuses NUL in
 * a query. An unpaired surrogate has no UTF-8 form, so the byte ranges could not hold the source.
 */
export async function parsePostgresStatements(sql: string): Promise<PostgresParseOutcome> {
  const parser = await loadPostgresParser();
  if (sql.length === 0) return { ok: true, statements: [] };
  const nul = sql.indexOf('\0');
  if (nul >= 0) {
    return { ok: false, message: 'The SQL text holds a NUL character.', positionUtf16: nul };
  }
  const lone = LONE_SURROGATE.exec(sql);
  if (lone) {
    return {
      ok: false,
      message: 'The SQL text holds an unpaired UTF-16 surrogate.',
      positionUtf16: lone.index
    };
  }
  let result: ParseResult;
  try {
    result = parser.parseSync(sql);
  } catch (error) {
    if (isStackOverflow(error)) {
      return { ok: false, message: TOO_DEEP_MESSAGE, positionUtf16: null };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message, positionUtf16: errorPosition(error, sql) };
  }
  const bytes = Buffer.from(sql, 'utf8');
  const statements: PostgresStatement[] = [];
  // Walk forward once: each range's UTF-16 offset is the last one plus the decoded gap.
  let lastByte = 0;
  let lastUtf16 = 0;
  const utf16At = (byte: number): number => {
    lastUtf16 += bytes.subarray(lastByte, byte).toString('utf8').length;
    lastByte = byte;
    return lastUtf16;
  };
  for (const raw of result.stmts ?? []) {
    if (!raw.stmt) continue;
    const byteStart = raw.stmt_location ?? 0;
    const byteEnd = raw.stmt_len ? byteStart + raw.stmt_len : bytes.length;
    const startUtf16 = utf16At(byteStart);
    const endUtf16 = utf16At(byteEnd);
    statements.push({
      node: Object.keys(raw.stmt)[0] ?? '',
      stmt: raw.stmt,
      byteStart,
      byteEnd,
      startUtf16,
      endUtf16,
      text: sql.slice(startUtf16, endUtf16)
    });
  }
  return { ok: true, statements };
}
