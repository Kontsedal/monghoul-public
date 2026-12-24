/**
 * The query parameters a SQL text names: PostgreSQL's `$1`, ClickHouse's `{name:Type}` and
 * SQLite's `?1`, `:id`, `@id` and `$id` (`../sqlite/sqliteParameters.ts`), outside strings, quoted
 * names and comments. Pure, over `lexSql`, so the draft lists its parameters with no server call,
 * also while the text has an error elsewhere. The sidecar does not trust it: PostgreSQL's plan
 * reads the parser's tree, ClickHouse's its own lexer, and a parity test holds the three together.
 */
import { sqliteParametersOf } from '../sqlite/sqliteParameters';
import { lexSql, type SqlDialect, type SqlToken } from './sqlTokens';

/** The engines whose parameters a text names: the SQL lexer's dialects and SQLite. */
export type ParameterDialect = SqlDialect | 'sqlite';

export interface SqlParameterUse {
  /** PostgreSQL: "1" for `$1`. ClickHouse: the name. */
  name: string;
  /** PostgreSQL: the type of a cast (`$1::int` gives `int`). ClickHouse: the type text. */
  type: string | null;
  /** UTF-16 offsets of the placeholder. */
  start: number;
  end: number;
}

// ClickHouse's own form (`clickhouseTokens.ts` PARAMETER): a type holds no brace, `;` or line break.
const CLICKHOUSE_PARAMETER = /\{\s*([\p{L}_][\p{L}\p{N}_]*)\s*:([^};\n\r]*)\}/uy;

/** The words that end PostgreSQL's type names of more than one word (`double precision`). */
const TYPE_TAILS: Record<string, string[][]> = {
  timestamp: [
    ['with', 'time', 'zone'],
    ['without', 'time', 'zone']
  ],
  time: [
    ['with', 'time', 'zone'],
    ['without', 'time', 'zone']
  ],
  double: [['precision']],
  character: [['varying']],
  bit: [['varying']]
};

/**
 * The type a PostgreSQL cast after `tokens[i]` names: a word, with its schema when one touches it
 * (`pg_catalog.date`), then `(...)` that touches, the rest of a name of more words
 * (`timestamp(3) with time zone`), and `[]` that touch.
 */
function castAfter(tokens: SqlToken[], i: number, text: string): string | null {
  const cast = tokens[i + 1];
  const word = tokens[i + 2];
  if (
    cast?.text !== '::' ||
    word === undefined ||
    (word.kind !== 'word' && word.kind !== 'quoted')
  ) {
    return null;
  }
  let end = word.end;
  let k = i + 3;
  let last = word;
  // `pg_catalog.date`: the schema and the name, when they touch.
  const dot = tokens[k];
  const named = tokens[k + 1];
  if (
    dot?.text === '.' &&
    dot.start === end &&
    named !== undefined &&
    (named.kind === 'word' || named.kind === 'quoted') &&
    named.start === dot.end
  ) {
    end = named.end;
    last = named;
    k += 2;
  }
  /** `numeric(10, 2)`: the bracket group, when it touches the name. */
  const bracketGroup = (): boolean => {
    if (tokens[k]?.kind !== 'open' || tokens[k]?.text !== '(' || tokens[k]?.start !== end) {
      return false;
    }
    let depth = 0;
    for (; k < tokens.length; k++) {
      const token = tokens[k] as SqlToken;
      if (token.kind === 'open') depth++;
      if (token.kind === 'close' && --depth === 0) {
        end = token.end;
        k++;
        break;
      }
    }
    return true;
  };
  const grouped = bracketGroup();
  // `timestamp with time zone`, `double precision`: the words that end the name.
  for (const tail of TYPE_TAILS[last.text.toLowerCase()] ?? []) {
    if (tail.every((part, n) => tokens[k + n]?.text.toLowerCase() === part)) {
      end = (tokens[k + tail.length - 1] as SqlToken).end;
      k += tail.length;
      break;
    }
  }
  // `character varying(20)`: the group after the words.
  if (!grouped) bracketGroup();
  // `int[]`, `text[][]`.
  while (tokens[k]?.text === '[' && tokens[k + 1]?.text === ']' && tokens[k]?.start === end) {
    end = (tokens[k + 1] as SqlToken).end;
    k += 2;
  }
  return text.slice(word.start, end);
}

/** Every parameter use of `text`, in text order. */
export function parametersOf(text: string, dialect: ParameterDialect): SqlParameterUse[] {
  if (dialect === 'sqlite') return sqliteParametersOf(text);
  const tokens = lexSql(text, dialect);
  const uses: SqlParameterUse[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as SqlToken;
    if (dialect === 'clickhouse') {
      if (token.text !== '{' || token.kind === 'string' || token.kind === 'comment') continue;
      CLICKHOUSE_PARAMETER.lastIndex = token.start;
      const match = CLICKHOUSE_PARAMETER.exec(text);
      if (!match) continue;
      const end = token.start + match[0].length;
      uses.push({
        name: match[1] as string,
        type: (match[2] as string).trim(),
        start: token.start,
        end
      });
      while (i + 1 < tokens.length && (tokens[i + 1] as SqlToken).start < end) i++;
      continue;
    }
    // PostgreSQL: `$` and the digits after it, touching; `$0`, `$1abc` and `a$1` are none.
    if (token.text !== '$' || token.kind !== 'symbol') continue;
    const number = tokens[i + 1];
    if (number?.kind !== 'number' || number.start !== token.end || !/^[0-9]+$/.test(number.text)) {
      continue;
    }
    const after = tokens[i + 2];
    if (after !== undefined && after.start === number.end && after.kind === 'word') continue;
    const value = Number(number.text);
    if (value < 1) continue;
    uses.push({
      name: String(value),
      type: castAfter(tokens, i + 1, text),
      start: token.start,
      end: number.end
    });
    i++;
  }
  return uses;
}

export interface SqlParameterField {
  name: string;
  /** The first use's type. */
  type: string | null;
  /** The other types the text gives the same name. */
  otherTypes: string[];
}

/** One field for each name, in the order of its first use. */
export function uniqueParameters(uses: readonly SqlParameterUse[]): SqlParameterField[] {
  const fields = new Map<string, SqlParameterField>();
  for (const use of uses) {
    const field = fields.get(use.name);
    if (!field) {
      fields.set(use.name, { name: use.name, type: use.type, otherTypes: [] });
    } else if (
      use.type !== null &&
      use.type !== field.type &&
      !field.otherTypes.includes(use.type)
    ) {
      if (field.type === null) field.type = use.type;
      else field.otherTypes.push(use.type);
    }
  }
  return [...fields.values()];
}
