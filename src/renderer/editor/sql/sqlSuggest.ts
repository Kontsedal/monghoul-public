/**
 * The completion list of the caret: what the scope of the caret asks
 * for, from what the source holds in memory. Pure.
 *
 * - After a qualifier: `alias.` and `table.` give that relation's columns, `schema.` its
 *   relations, `schema.table.` the columns of that table.
 * - In FROM, JOIN and a write's target: relations, schemas and CTE names; no columns.
 * - In INSERT's column list: the target's columns.
 * - In `JOIN ... USING (|)` and a SET target: bare column names, which is all SQL takes there.
 * - In the clauses of expressions (SELECT, WHERE, ON, GROUP BY, HAVING, ORDER BY, SET): the
 *   columns of the relations in scope first, the caret's own block before the blocks around it;
 *   a column name two relations share comes as `alias.column`. Then the aliases, then keywords.
 * - In a comment or a string: nothing. Where the scope names no relation it can read, the
 *   draft's whole list.
 *
 * A list made while some columns still load is incomplete, so the editor asks again at the next
 * keystroke and the columns come in when they are loaded. `suggest` asks the loader for what it
 * misses; the loader waits for a pause in the typing before it reads the server.
 */

import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import { functionsFor } from './functions/sqlSuggestFunctions';
import {
  clickhouseIdentifier,
  completionList,
  type SqlColumnFacts,
  type SqlCompletionEntry,
  type SqlCompletionSource,
  type SqlRelationRef,
  sqlIdentifier
} from './sqlCompletion';
import { joinOnItems, joinTargetItems } from './sqlJoin';
import { keywordsAt, windowKeywordsAt } from './sqlKeywords';
import { operandAt } from './sqlOperandContext';
import { relationColumns as columnsOfRelation, outputAliases } from './sqlOutputs';
import { positionAt, type SqlPosition } from './sqlPosition';
import { analyzeScope, type SqlScope, type SqlScopeRelation } from './sqlScope';
import { valueColumn, valueText } from './sqlValueContext';
import {
  insertColumnItems,
  insertTemplateItem,
  isWordsFor,
  setColumnItems,
  valueItems
} from './sqlWriteSuggest';

/** The clauses whose words are expressions over the relations in scope. */
const EXPRESSION_CLAUSES = new Set<SqlScope['clause']>([
  'select-list',
  'where',
  'qualify',
  'join-on',
  'group-by',
  'having',
  'order-by',
  'set'
]);

const RELATION_CLAUSES = new Set<SqlScope['clause']>(['from', 'join-target', 'table-target']);

const dialectOf = (source: SqlCompletionSource): SqlDialect =>
  source.quote === '`' ? 'clickhouse' : 'postgresql';

/**
 * The names before the word, from the left: `sales.orders.` gives `['sales', 'orders']`. Null
 * when the word has no `.` before it; an empty list for a `.` after no name (`1.`). It reads the
 * tokens of the whole text, so a long string or a comment before it changes nothing.
 */
export function qualifierBefore(
  text: string,
  wordStart: number,
  dialect: SqlDialect,
  all: readonly SqlToken[] = lexSql(text, dialect)
): string[] | null {
  if (text[wordStart - 1] !== '.') return null;
  const tokens: SqlToken[] = [];
  for (const token of all) {
    if (token.end > wordStart) break;
    if (token.kind !== 'comment') tokens.push(token);
  }
  const names: string[] = [];
  let i = tokens.length - 1;
  const isDot = (token: SqlToken | undefined) => token?.kind === 'symbol' && token.text === '.';
  while (isDot(tokens[i])) {
    const name = tokens[i - 1];
    if (!name || (name.kind !== 'word' && name.kind !== 'quoted') || name.open) break;
    names.unshift(
      name.kind === 'word' && dialect === 'postgresql' ? name.value.toLowerCase() : name.value
    );
    i -= 2;
  }
  return names;
}

/**
 * The relation of the scope that `name` names: its alias first, then its own name. Names compare
 * exactly: an unquoted PostgreSQL name is already folded, and a quoted one keeps its case.
 */
function relationNamed(scope: SqlScope, name: string): SqlScopeRelation | undefined {
  return (
    scope.relations.find((relation) => relation.alias === name) ??
    scope.relations.find((relation) => !relation.alias && relation.name === name) ??
    scope.relations.find((relation) => relation.name === name)
  );
}

const refOf = (relation: { schema?: string; name: string }): SqlRelationRef => ({
  ...(relation.schema === undefined ? {} : { schema: relation.schema }),
  name: relation.name
});

/** A column's marks for its description: PK, FK, NOT NULL. */
function marksOf(column: SqlColumnFacts): string[] {
  return [
    ...(column.primaryKey ? ['PK'] : []),
    ...(column.foreignKey ? ['FK'] : []),
    ...(column.notNull && !column.primaryKey ? ['NOT NULL'] : [])
  ];
}

/** The entry of one column of `owner`, with `prefix.` before it when `prefix` is set. */
function columnEntry(
  column: SqlColumnFacts,
  owner: string,
  identifier: (name: string) => string,
  prefix?: string
): SqlCompletionEntry {
  return {
    label: prefix ? `${prefix}.${column.name}` : column.name,
    insertText: prefix
      ? `${identifier(prefix)}.${identifier(column.name)}`
      : identifier(column.name),
    kind: 'column',
    detail: column.type,
    description: [owner, ...marksOf(column)].join(' · '),
    ...(prefix ? { filterText: column.name } : {})
  };
}

const columnEntries = (
  columns: readonly SqlColumnFacts[],
  owner: string,
  identifier: (name: string) => string
) => columns.map((column) => columnEntry(column, owner, identifier));

export interface SuggestInput {
  text: string;
  /** The caret, a UTF-16 offset of the text. */
  offset: number;
  /** The start of the word the completion replaces. */
  wordStart: number;
  word: string;
  source: SqlCompletionSource;
  /** `lexSql(text, dialect)` when the caller has them: one lexing a keystroke. */
  tokens?: readonly SqlToken[];
}

/**
 * `INSERT INTO [schema.]name |`: the word comes right after INSERT's target. MERGE's
 * target, a column list and an alias give false.
 */
function afterInsertTarget(
  tokens: readonly SqlToken[],
  wordStart: number,
  verb: string | null
): boolean {
  if (verb !== 'INSERT') return false;
  const before = tokens.filter((token) => token.end <= wordStart && token.kind !== 'comment');
  const isName = (token: SqlToken | undefined) =>
    token !== undefined && !token.open && (token.kind === 'word' || token.kind === 'quoted');
  let i = before.length - 1;
  if (!isName(before[i])) return false;
  i--;
  while (before[i]?.kind === 'symbol' && before[i]?.text === '.' && isName(before[i - 1])) i -= 2;
  return keywordOf(before[i]) === 'INTO';
}

/** True while a loader is still to give these columns. */
const loading = (source: SqlCompletionSource, columns: unknown): boolean =>
  source.load !== undefined && columns === undefined;

/** A completion list: its entries, and whether more come while columns load. */
interface SuggestList {
  entries: SqlCompletionEntry[];
  incomplete: boolean;
}

/** The caret as each part of the list reads it: its word, its scope and the columns there. */
interface Caret extends ReturnType<typeof columnReads> {
  text: string;
  offset: number;
  wordStart: number;
  word: string;
  source: SqlCompletionSource;
  dialect: SqlDialect;
  /** Writes a name as the dialect takes it, quoted when it must be. */
  identifier: (name: string) => string;
  tokens: readonly SqlToken[];
  scope: SqlScope;
  /** The entries that fit the word, ranked and cut. */
  list(entries: SqlCompletionEntry[], incomplete?: boolean): SuggestList;
}

/** The names and keywords a list at the caret takes, whatever its clause. */
interface CaretWords {
  position: SqlPosition;
  /** The word before the caret ends an operand, so an operator or a clause comes next. */
  afterOperand: boolean;
  /** The keywords that fit the position; null when the table does not know it. */
  valid: string[] | null;
  keywordItems: SqlCompletionEntry[];
  functions: readonly SqlCompletionEntry[];
  relations: SqlCompletionEntry[];
  cteEntries: SqlCompletionEntry[];
}

/** The columns of the scope's relations, from what the source holds in memory. */
function columnReads(
  text: string,
  source: SqlCompletionSource,
  dialect: SqlDialect,
  scope: SqlScope
) {
  /** The columns of `ref`, asking the loader when it does not hold them. */
  const columnsOf = (ref: SqlRelationRef) => {
    const columns = source.columnsOf?.(ref);
    if (columns === undefined) source.load?.([ref]);
    return columns;
  };
  /**
   * The columns of any relation of the scope: a table's from the loader, a CTE's or a
   * derived table's from the outputs of its body. Undefined while a source loads; none when the
   * outputs cannot be told.
   */
  const relationColumns = (relation: SqlScopeRelation): readonly SqlColumnFacts[] | undefined => {
    // `undefined` while a source loads, so the list says that more come.
    const outputs = columnsOfRelation(relation, scope, text, dialect, columnsOf);
    return outputs === undefined ? undefined : (outputs ?? []);
  };
  /**
   * The columns a write names on a table: with the ones the role may write but not read
   * (PostgreSQL). Other relations give their columns.
   */
  const writeColumns = (relation: SqlScopeRelation): readonly SqlColumnFacts[] | undefined => {
    if (relation.kind !== 'table' || !source.writeColumnsOf) return relationColumns(relation);
    const ref = refOf(relation);
    const columns = source.writeColumnsOf(ref);
    if (columns === undefined) source.load?.([ref]);
    return columns;
  };
  return { columnsOf, relationColumns, writeColumns };
}

/** The list after a qualifier: a relation's columns, or a schema's relations. */
function afterQualifier(
  { scope, source, identifier, list, columnsOf, relationColumns }: Caret,
  qualifier: string[]
): SuggestList {
  if (qualifier.length === 0) return { entries: [], incomplete: false };
  const last = qualifier[qualifier.length - 1] as string;
  if (qualifier.length >= 2) {
    const columns = columnsOf({ schema: qualifier[qualifier.length - 2] as string, name: last });
    return list(columnEntries(columns ?? [], last, identifier), loading(source, columns));
  }
  const relation = relationNamed(scope, last);
  if (relation) {
    const columns = relationColumns(relation);
    return list(
      columnEntries(columns ?? [], relation.alias ?? relation.name, identifier),
      loading(source, columns)
    );
  }
  // A schema (a ClickHouse database): its relations; else a table the scope does not name.
  const inSchema = source.relationsIn?.(last);
  // A known schema is not also described as a table: that costs a server read.
  const isSchema = source.entries.some((entry) => entry.kind === 'schema' && entry.label === last);
  if (inSchema === undefined) source.load?.([], [last]);
  const loaded = isSchema ? [] : columnsOf({ name: last });
  return list(
    [
      ...(inSchema ?? []).map(({ name, detail }) => ({
        label: name,
        insertText: identifier(name),
        kind: 'relation' as const,
        ...(detail ? { detail } : {})
      })),
      ...columnEntries(loaded ?? [], last, identifier)
    ],
    loading(source, loaded) || (source.load !== undefined && inSchema === undefined)
  );
}

/** The words for the caret, from the position the tokens before it give. */
function wordsAt({
  word,
  wordStart,
  source,
  dialect,
  identifier,
  tokens,
  scope
}: Caret): CaretWords {
  const keywords = source.entries.filter((entry) => entry.kind === 'keyword');
  // Functions come once a letter is typed: an empty word would list hundreds.
  const functions = word === '' ? [] : functionsFor(scope.clause, dialect);
  const relations = source.entries.filter(
    (entry) => entry.kind === 'relation' || entry.kind === 'schema'
  );
  const cteEntries: SqlCompletionEntry[] = scope.ctes.map((name) => ({
    label: name,
    insertText: identifier(name),
    kind: 'cte',
    detail: 'CTE'
  }));

  // The keywords that fit the caret's position: those first; the others only after a
  // typed letter, last. A position the table does not know keeps every keyword.
  const position = positionAt(tokens, wordStart, scope.statementStart);
  const afterOperand = position.previous === 'operand';
  // ClickHouse's ARRAY JOIN has no join target: its next words are FROM's.
  const keywordClause =
    scope.clause === 'join-target' && !scope.join?.target ? 'from' : scope.clause;
  // A window's brackets have words of their own: no AS, FROM or LIMIT there.
  const valid = scope.window
    ? windowKeywordsAt(position, scope.window)
    : keywordsAt(position, keywordClause, dialect, afterOperand);
  const keywordItems = ((): SqlCompletionEntry[] => {
    if (valid === null) return keywords;
    const fit = new Set(valid);
    return [
      // The table's order, the most usual word first, through a rank a step apart each.
      ...valid.map((word, index) => ({
        label: word,
        insertText: word,
        kind: 'keyword' as const,
        rank: 6 + index / 1000
      })),
      ...(word === ''
        ? []
        : keywords.filter((entry) => !fit.has(entry.label)).map((entry) => ({ ...entry, rank: 9 })))
    ];
  })();
  return { position, afterOperand, valid, keywordItems, functions, relations, cteEntries };
}

/** The list in FROM, JOIN and a write's target: relations, or the keywords after one. */
function relationClauseList(caret: Caret, words: CaretWords): SuggestList {
  const { word, wordStart, source, identifier, tokens, scope, list, writeColumns } = caret;
  const { position, afterOperand, valid, keywordItems, functions, relations, cteEntries } = words;
  // `JOIN orders AS o|`: the word is the alias, and no entry may replace it.
  if (position.previousWord === 'AS') return { entries: [], incomplete: false };
  // Right after a relation's name the word may be its alias: one letter gets no list,
  // so Enter cannot replace the alias with ON or ORDER BY; a longer word gets the keywords that
  // start with it, and no ON text.
  const aliasSlot =
    afterOperand &&
    word !== '' &&
    (['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE', 'ONLY'].includes(position.wordBefore ?? '') ||
      position.secondText === ',' ||
      position.secondText === '.');
  if (aliasSlot && valid !== null) {
    if (word.length < 2) return { entries: [], incomplete: false };
    const typed = word.toUpperCase();
    const fit = new Set(valid);
    return list(
      keywordItems.filter((entry) => fit.has(entry.label) && entry.label.startsWith(typed))
    );
  }
  // A FROM or JOIN item is typed: the next word is a keyword, or ON with a key's text first.
  if (afterOperand && valid !== null) {
    const on =
      scope.clause === 'join-target'
        ? joinOnItems(scope, source, identifier).entries.map((entry) => ({
            ...entry,
            label: `ON ${entry.label}`,
            insertText: `ON ${entry.insertText}`
          }))
        : [];
    // `INSERT INTO t `: the columns and their VALUES as one snippet.
    // Only right after INSERT's target, `[schema.]name`: not MERGE's, not after a column
    // list.
    const target = scope.relations.find((relation) => relation.depth === 0);
    const targetColumns =
      scope.clause === 'table-target' &&
      afterInsertTarget(tokens, wordStart, position.verb) &&
      target?.kind === 'table'
        ? writeColumns(target)
        : undefined;
    const template = targetColumns ? insertTemplateItem(targetColumns, identifier) : null;
    return list([...on, ...(template ? [template] : []), ...keywordItems], source.incomplete);
  }
  // After JOIN: the relations a link joins to the block, with their ON text, first.
  const joins =
    scope.clause === 'join-target'
      ? joinTargetItems(scope, source, identifier)
      : { entries: [], waiting: false };
  return list(
    [
      ...joins.entries,
      ...cteEntries,
      ...relations,
      // FROM and JOIN take table functions.
      ...functions,
      ...keywordItems
    ],
    source.incomplete || joins.waiting
  );
}

/** The relations whose columns can be read: tables, CTEs, and derived tables with an alias. */
const readableRelations = (scope: SqlScope): SqlScopeRelation[] =>
  scope.relations.filter(
    (relation) =>
      relation.kind !== 'derived' || (relation.body !== undefined && relation.alias !== undefined)
  );

/** The list where SQL takes only bare column names: INSERT's list, a SET target and USING. */
function bareColumnList(caret: Caret): SuggestList {
  const {
    text,
    wordStart,
    source,
    dialect,
    identifier,
    scope,
    list,
    relationColumns,
    writeColumns
  } = caret;
  // Bare names: the target's for INSERT's list and SET, every own relation's for USING.
  const from =
    scope.clause === 'using'
      ? readableRelations(scope).filter((relation) => relation.depth === 0)
      : scope.relations
          .filter((relation) => relation.kind === 'table' && relation.depth === 0)
          .slice(0, 1);
  const loaded = from.map((relation) => ({
    relation,
    columns: scope.clause === 'using' ? relationColumns(relation) : writeColumns(relation)
  }));
  const seen = new Set<string>();
  const entries: SqlCompletionEntry[] = [];
  for (const { relation, columns } of loaded) {
    const owner = relation.alias ?? relation.name;
    // INSERT's list and SET: the columns the role may still write.
    const written =
      scope.clause === 'insert-columns'
        ? insertColumnItems(columns ?? [], owner, text, wordStart, dialect, identifier)
        : scope.clause === 'set-target'
          ? setColumnItems(columns ?? [], owner, text, wordStart, dialect, identifier)
          : (columns ?? []).map((column) => columnEntry(column, owner, identifier));
    for (const entry of written) {
      if (seen.has(entry.label)) continue;
      seen.add(entry.label);
      entries.push(entry);
    }
  }
  const waiting = loaded.some(({ columns }) => loading(source, columns));
  if (entries.length > 0 || from.length > 0) {
    return list(entries, waiting);
  }
  return list(source.entries.slice());
}

/**
 * The list in an expression: the columns in scope, then the aliases, functions and keywords.
 * `values` are those of the column the caret compares. Null when no relation of the scope can be
 * read.
 */
function expressionList(
  caret: Caret,
  words: CaretWords,
  values: readonly SqlCompletionEntry[]
): SuggestList | null {
  const { text, wordStart, source, dialect, identifier, scope, list, relationColumns } = caret;
  const { keywordItems, functions, relations, cteEntries } = words;
  const readable = readableRelations(scope);
  if (readable.length === 0) return null;
  // The columns of each relation in scope; a name two relations of one block share comes with
  // its relation's name before it.
  const loaded = readable.map((relation) => ({ relation, columns: relationColumns(relation) }));
  const waitingFor = loaded.some(({ columns }) => columns === undefined);
  // The output aliases of the caret's own select list: PostgreSQL reads them in
  // ORDER BY and GROUP BY only; ClickHouse in every clause, the select list's earlier items too.
  const outputs = new Set(
    scope.select &&
      (dialect === 'clickhouse' ? true : scope.clause === 'order-by' || scope.clause === 'group-by')
      ? outputAliases(
          text,
          { start: scope.select.start, end: Math.min(scope.select.end, wordStart) },
          dialect
        )
      : []
  );
  // Where a bare name is the output (PostgreSQL's ORDER BY, every ClickHouse clause), an output
  // of a column's name keeps its entry, and the column comes with its relation's name before it.
  // PostgreSQL's GROUP BY reads a bare name as the input column.
  const outputWins = dialect === 'clickhouse' || scope.clause === 'order-by';
  const count = new Map<string, number>();
  for (const { relation, columns } of loaded) {
    if (relation.depth !== 0) continue;
    for (const column of columns ?? []) {
      count.set(column.name, (count.get(column.name) ?? 0) + 1);
    }
  }
  const columnItems: SqlCompletionEntry[] = [];
  const seen = new Set<string>();
  for (const { relation, columns } of loaded) {
    const owner = relation.alias ?? relation.name;
    for (const column of columns ?? []) {
      const shared =
        relation.depth === 0 &&
        ((count.get(column.name) ?? 0) > 1 || (outputWins && outputs.has(column.name)));
      if (shared) {
        columnItems.push(columnEntry(column, owner, identifier, owner));
        continue;
      }
      // An outer block's column whose name a relation of the caret's block has is the inner
      // one there, or an ambiguous name.
      if (relation.depth !== 0 && count.has(column.name)) continue;
      if (seen.has(column.name)) continue;
      seen.add(column.name);
      columnItems.push(columnEntry(column, owner, identifier));
    }
  }
  const aliases: SqlCompletionEntry[] = scope.relations
    .filter((relation) => relation.alias || relation.kind !== 'derived')
    .map((relation) => {
      const name = relation.alias ?? relation.name;
      return {
        label: name,
        insertText: identifier(name),
        kind: 'alias' as const,
        detail: relation.alias ? `${relation.name || 'subquery'}` : relation.kind
      };
    });
  if (!outputWins) for (const item of columnItems) outputs.delete(item.label);
  const outputItems: SqlCompletionEntry[] = [...outputs].map((name) => ({
    label: name,
    insertText: identifier(name),
    kind: 'alias',
    // Before the columns: ORDER BY a name the query gives is the usual wish.
    rank: -0.5,
    detail: 'output'
  }));
  // While the columns load, the draft's own (the Browse relation's) stay in the list.
  const waiting =
    columnItems.length === 0 ? source.entries.filter((entry) => entry.kind === 'column') : [];
  // After ON: the ON text of each link of the joined relation, first.
  const joins =
    scope.clause === 'join-on'
      ? joinOnItems(scope, source, identifier)
      : { entries: [], waiting: false };
  return list(
    [
      ...joins.entries,
      ...values,
      ...outputItems,
      ...columnItems,
      ...waiting,
      ...aliases,
      ...cteEntries,
      ...functions,
      ...relations,
      ...keywordItems
    ],
    source.incomplete || (waitingFor && source.load !== undefined) || joins.waiting
  );
}

/** The list for the caret, ranked and cut (`completionList`). */
export function suggest(input: SuggestInput): SuggestList {
  const { text, offset, wordStart, source, word } = input;
  const dialect = dialectOf(source);
  const identifier = dialect === 'clickhouse' ? clickhouseIdentifier : sqlIdentifier;
  // One lexing of the text serves the scope, the qualifier, the operand and its column.
  const tokens = input.tokens ?? lexSql(text, dialect);
  const scope = analyzeScope(text, offset, dialect, tokens);
  if (scope.caretIn === 'comment' || scope.caretIn === 'string')
    return { entries: [], incomplete: false };
  const list = (entries: SqlCompletionEntry[], incomplete = false) =>
    completionList({ entries, incomplete }, word, true);
  const caret: Caret = {
    text,
    offset,
    wordStart,
    word,
    source,
    dialect,
    identifier,
    tokens,
    scope,
    list,
    ...columnReads(text, source, dialect, scope)
  };

  const qualifier = qualifierBefore(text, wordStart, dialect, tokens);
  if (qualifier !== null) return afterQualifier(caret, qualifier);

  const words = wordsAt(caret);
  const { valid, afterOperand, keywordItems, functions, cteEntries } = words;

  // `OVER (|`: PARTITION BY or ORDER BY comes first, no name.
  if (scope.window === 'start') return list(keywordItems);

  if (RELATION_CLAUSES.has(scope.clause)) return relationClauseList(caret, words);

  // An expression ended (`WHERE total |`): an operator word comes next, never a name.
  if (EXPRESSION_CLAUSES.has(scope.clause) && afterOperand && valid !== null) {
    return list(keywordItems);
  }

  // The value of a column: after a comparison, after IS, at a VALUES slot.
  const operand = operandAt(text, wordStart, dialect, tokens);
  const operandColumn = operand
    ? valueColumn(text, offset, operand, source, dialect, { scope })
    : null;
  const operandFacts = operandColumn === 'loading' ? null : operandColumn;
  if (operand?.operator === 'is') {
    // After IS only its words; TRUE and FALSE for a boolean column only.
    const drop = isWordsFor(operandFacts, dialect);
    return list(keywordItems.filter((entry) => !drop?.has(entry.label)));
  }
  const quoted = (label: string) =>
    `'${valueText(
      label,
      { qualifier: [], column: '', innerStart: 0, innerEnd: 0, escaped: dialect === 'clickhouse' },
      dialect
    )}'`;
  const values = operand && operandFacts ? valueItems(operand, operandFacts, dialect, quoted) : [];

  if (
    scope.clause === 'insert-columns' ||
    scope.clause === 'set-target' ||
    scope.clause === 'using'
  ) {
    return bareColumnList(caret);
  }

  if (EXPRESSION_CLAUSES.has(scope.clause) && scope.relations.length > 0) {
    const inScope = expressionList(caret, words, values);
    if (inScope) return inScope;
  }
  // No scope to read: the draft's whole list (the Browse columns, names, keywords).
  return list(
    [
      // A VALUES slot's values.
      ...values,
      ...cteEntries,
      ...source.entries.filter((entry) => entry.kind !== 'keyword'),
      ...functions,
      ...keywordItems
    ],
    source.incomplete
  );
}
