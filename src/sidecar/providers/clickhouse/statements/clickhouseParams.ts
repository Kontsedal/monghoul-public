/**
 * ClickHouse's query parameters: the `{name:Type}` of a statement, the values a run binds, and
 * their URL text (`param_<name>`, `clickhouseHttp.ts`). Names and types come from ClickHouse's own
 * lexer (`clickhouseTokens.ts`). A value goes in its type's escaped text form: `String`,
 * `FixedString`, their aliases and `Enum` escape backslash, tab, line breaks and NUL; other types
 * take the text as typed (`['a','b']`). NULL is `\N`, for a `Nullable` type only.
 */
import { parametersMissingText } from '@shared/providers/sql/sqlParameterTexts';
import type { SqlParameter, SqlRequest } from '@shared/providers/sql/sqlRequest';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { lexClickhouse } from './clickhouseTokens';

export interface ClickhouseParameterUse {
  name: string;
  /** The type text, as written: `UInt64`, `Nullable(String)`, `Array(String)`. */
  type: string;
}

const PARAMETER_PARTS = /^\{\s*([\p{L}_][\p{L}\p{N}_]*)\s*:(.*)\}$/su;

/** The `{name:Type}` uses of `text`, in order; none when the text does not lex. */
export function clickhouseParameterUses(text: string): ClickhouseParameterUse[] {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return [];
  const uses: ClickhouseParameterUse[] = [];
  for (const token of lexed.tokens) {
    if (token.kind !== 'parameter') continue;
    const match = PARAMETER_PARTS.exec(text.slice(token.start, token.end));
    if (match) uses.push({ name: match[1] as string, type: (match[2] as string).trim() });
  }
  return uses;
}

/** The type with its `LowCardinality(...)` and `Nullable(...)` taken off. */
export function baseTypeOf(type: string): string {
  let base = type.trim();
  for (;;) {
    const wrapped = /^(?:LowCardinality|Nullable)\s*\((.*)\)$/is.exec(base);
    if (!wrapped) return base;
    base = (wrapped[1] as string).trim();
  }
}

/** Whether a NULL fits the type: `Nullable(...)`, also inside `LowCardinality(...)`. */
export function nullableType(type: string): boolean {
  return /^(?:LowCardinality\s*\(\s*)?Nullable\s*\(/i.test(type.trim());
}

/**
 * The types whose text the server reads in the escaped form: `String`, `FixedString(n)`, their
 * case-insensitive SQL aliases (ClickHouse's `registerAlias` list, a length after an alias is
 * ignored) and `Enum`.
 */
const ESCAPED_TYPE = new RegExp(
  '^(?:String|FixedString\\s*\\(.*\\)|Enum(?:8|16)?\\s*\\(.*\\)|(?:' +
    [
      'CHAR',
      'NCHAR',
      'CHARACTER',
      'VARCHAR',
      'NVARCHAR',
      'VARCHAR2',
      'TEXT',
      'TINYTEXT',
      'MEDIUMTEXT',
      'LONGTEXT',
      'BLOB',
      'CLOB',
      'TINYBLOB',
      'MEDIUMBLOB',
      'LONGBLOB',
      'BYTEA',
      'BINARY',
      'VARBINARY',
      'BINARY VARYING',
      'BINARY LARGE OBJECT',
      'CHARACTER VARYING',
      'CHARACTER LARGE OBJECT',
      'CHAR VARYING',
      'CHAR LARGE OBJECT',
      'NCHAR VARYING',
      'NCHAR LARGE OBJECT',
      'NATIONAL CHAR',
      'NATIONAL CHARACTER',
      'NATIONAL CHAR VARYING',
      'NATIONAL CHARACTER VARYING',
      'NATIONAL CHARACTER LARGE OBJECT'
    ].join('|') +
    ')(?:\\s*\\(.*\\))?)$',
  'is'
);

/** The URL text of a value for a parameter of `type`. */
export function clickhouseParamText(text: string | null, type: string): string {
  if (text === null) return '\\N';
  if (!ESCAPED_TYPE.test(baseTypeOf(type).replace(/\s+/g, ' '))) return text;
  return text.replace(/[\\\t\n\r\0]/g, (ch) =>
    ch === '\\' ? '\\\\' : ch === '\t' ? '\\t' : ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : '\\0'
  );
}

const parameterNullText = (name: string, type: string) =>
  `Parameter ${name} has the type ${type}, which cannot be NULL.`;
export const PARAMETERS_WRITE_TEXT =
  'ClickHouse writes run with no query parameters in this version.';

function refused(reason: string, message: string): never {
  throw new StatementNotSupportedError(reason, message);
}

/**
 * The values `text`'s parameters bind, in the order of first use, from the saved list (named
 * entries): a missing one and a NULL for a type that is not `Nullable` are refused before any
 * request. A saved value the statement does not use is not sent.
 */
export function clickhouseBindOf(
  text: string,
  parameters: SqlRequest['parameters']
): SqlParameter[] {
  const bind: SqlParameter[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const use of clickhouseParameterUses(text)) {
    if (seen.has(use.name)) continue;
    seen.add(use.name);
    const entry = parameters.find((parameter) => parameter.name === use.name);
    if (entry === undefined) {
      missing.push(use.name);
      continue;
    }
    if (entry.text === null && !nullableType(use.type)) {
      refused('parameter-null', parameterNullText(use.name, use.type));
    }
    bind.push({ name: use.name, typeOid: null, text: entry.text });
  }
  if (missing.length > 0) refused('parameters-missing', parametersMissingText(missing));
  return bind;
}

/**
 * The `param_` entries of a run, by name: each bound value in the text form of its first use's
 * type. The executor sends them apart from the settings, so a settings constraint never drops one.
 */
export function clickhouseParamsOf(
  text: string,
  parameters: SqlRequest['parameters']
): Record<string, string> {
  const types = new Map<string, string>();
  for (const use of clickhouseParameterUses(text)) {
    if (!types.has(use.name)) types.set(use.name, use.type);
  }
  const params: Record<string, string> = {};
  for (const parameter of parameters) {
    const type = parameter.name == null ? undefined : types.get(parameter.name);
    if (type !== undefined)
      params[parameter.name as string] = clickhouseParamText(parameter.text, type);
  }
  return params;
}
