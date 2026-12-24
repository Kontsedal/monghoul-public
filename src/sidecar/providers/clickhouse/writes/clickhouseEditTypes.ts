/**
 * What the grid may edit in a ClickHouse table: the engines whose rows an ALTER UPDATE or DELETE
 * can change (the MergeTree family), the columns an engine reads (a Replacing version, a
 * Collapsing sign, a Summing column), and per column type whether a cell may be edited and
 * whether the type can be a key with an exact comparison. Pure.
 */
import { editBaseType, enumLabelsOf } from '@shared/providers/clickhouse/clickhouseEnum';
import { lexClickhouse } from '../statements/clickhouseTokens';

/** The engines whose rows the grid may edit. */
export const EDIT_ENGINES =
  /^(?:Replicated|Shared)?(?:Replacing|Collapsing|VersionedCollapsing|Summing|Aggregating)?MergeTree$/;

/** A column type's edit facts: may a cell be edited; may the type be a key; an enum's labels. */
export interface ClickhouseTypeFacts {
  editable: boolean;
  key: boolean;
  enumLabels?: string[];
}

const NO: ClickhouseTypeFacts = { editable: false, key: false };
const YES: ClickhouseTypeFacts = { editable: true, key: true };

export function columnTypeFacts(type: string): ClickhouseTypeFacts {
  const base = editBaseType(type);
  if (/^(?:Simple)?AggregateFunction\(/.test(base)) return NO;
  if (/^U?Int(?:8|16|32|64|128|256)$/.test(base)) return YES;
  // A float has no exact comparison (NaN, -0), so it is no key.
  if (base === 'Float32' || base === 'Float64') return { editable: true, key: false };
  if (/^Decimal(?:32|64|128|256)?\(/.test(base)) return YES;
  if (base === 'String' || /^FixedString\(\d+\)$/.test(base)) return YES;
  if (/^Enum(?:8|16)?\(/.test(base)) {
    const labels = enumLabelsOf(base);
    return labels === null ? NO : { ...YES, enumLabels: labels };
  }
  if (['Bool', 'Date', 'Date32', 'UUID', 'IPv4', 'IPv6'].includes(base)) return YES;
  if (base === 'DateTime' || /^DateTime\('/.test(base) || /^DateTime64\(/.test(base)) return YES;
  return NO;
}

/** Whether a type is a number type the Summing engine sums with no column list. */
function isSummed(type: string): boolean {
  const base = editBaseType(type);
  return /^(?:U?Int\d+|Float32|Float64|Decimal(?:32|64|128|256)?\(.*\))$/s.test(base);
}

/** The arguments of an engine in its full text, each as its tokens; null when they do not parse. */
function engineArguments(engine: string, engineFull: string): string[][] | null {
  const lexed = lexClickhouse(engineFull);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  const at = tokens.findIndex((token) => token.kind === 'word' && token.text === engine);
  if (at === -1) return null;
  if (tokens[at + 1]?.kind !== 'open' || tokens[at + 1]?.text !== '(') return [];
  const args: string[][] = [[]];
  let depth = 0;
  for (let i = at + 2; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) break;
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') {
      if (depth === 0) return args[0]?.length === 0 && args.length === 1 ? [] : args;
      depth--;
    }
    if (depth === 0 && token.kind === 'symbol' && token.text === ',') {
      args.push([]);
      continue;
    }
    (args.at(-1) as string[]).push(token.kind === 'quoted' ? `\u0000${token.text}` : token.text);
  }
  return null;
}

/** The name an argument holds: one word or one quoted name; else null. */
function argumentName(arg: readonly string[]): string | null {
  if (arg.length !== 1) return null;
  const text = arg[0] as string;
  if (!text.startsWith('\u0000')) return /^[A-Za-z_][A-Za-z0-9_]*$/.test(text) ? text : null;
  const quoted = text.slice(1);
  return quoted.slice(1, -1).replace(/\\(.)/g, '$1');
}

/**
 * The columns the table's engine reads, so the grid may not change them; null when the engine's
 * arguments do not parse into the table's columns (the whole result is then `engine`).
 */
export function engineColumns(
  engine: string,
  engineFull: string,
  columns: readonly { name: string; type: string; inSortingKey: boolean }[]
): Set<string> | null {
  let args = engineArguments(engine, engineFull);
  if (args === null) return null;
  // A Replicated or Shared engine's first arguments are its Keeper path and replica name.
  if (/^(?:Replicated|Shared)/.test(engine)) {
    let strings = 0;
    while (strings < 2 && args[strings]?.length === 1 && /^'/.test(args[strings]?.[0] ?? '')) {
      strings++;
    }
    args = args.slice(strings);
  }
  const base = engine.replace(/^(?:Replicated|Shared)/, '');
  const known = new Set(columns.map((column) => column.name));
  const names = (list: readonly string[][]): Set<string> | null => {
    const out = new Set<string>();
    for (const arg of list) {
      const name = argumentName(arg);
      if (name === null || !known.has(name)) return null;
      out.add(name);
    }
    return out;
  };
  switch (base) {
    case 'MergeTree':
    case 'AggregatingMergeTree':
      return args.length === 0 ? new Set() : null;
    case 'ReplacingMergeTree':
      return args.length <= 2 ? names(args) : null;
    case 'CollapsingMergeTree':
      return args.length === 1 ? names(args) : null;
    case 'VersionedCollapsingMergeTree':
      return args.length === 2 ? names(args) : null;
    case 'SummingMergeTree': {
      if (args.length === 0) {
        return new Set(
          columns
            .filter((column) => !column.inSortingKey && isSummed(column.type))
            .map((column) => column.name)
        );
      }
      if (args.length !== 1) return null;
      // One name, or a tuple of names: `(a, b)`.
      const tokens = args[0] as string[];
      const inside =
        tokens[0] === '(' && tokens.at(-1) === ')' ? tokens.slice(1, -1) : (tokens as string[]);
      const list: string[][] = [[]];
      for (const token of inside) {
        if (token === ',') list.push([]);
        else (list.at(-1) as string[]).push(token);
      }
      return names(list);
    }
    default:
      return null;
  }
}
