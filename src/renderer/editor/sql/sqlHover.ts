/**
 * The hover of a SQL draft: what a pause on a name shows. Pure; it reads the
 * completion source's memory, and asks the loader for a relation it does not hold yet, showing
 * nothing this time.
 *
 * - A column (`o.customer_id`, or a bare name one relation of the block has): its type, its marks
 *   (PK, FK -> customers(id), NOT NULL, the default, identity, generated), the enum's first 12
 *   labels and the comment. A CTE's or a subquery's column shows its type.
 * - A relation in FROM or JOIN (also `schema.name`), or an alias: the relation it names, its
 *   columns' count, its keys and its comment. A CTE or a subquery shows what it is. In FROM and
 *   JOIN the name after a keyword or a comma is the relation, the word after it its alias.
 * - A function name followed by `(`, or a keyword-like function (`current_date`) that no column of
 *   the block has: its signatures and its doc. A function the database defines is not in the list.
 * A name two relations of the block share, or a name while one of them is not loaded yet, a
 * keyword, and a caret in a string or a comment show nothing. Text from the database (a comment, an
 * enum label, a name) is escaped, so it shows as text and never as Markdown.
 */

import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import { functionsNamed, type SqlFunction, signatureOf } from './functions/sqlFunctions';
import { namesCall } from './functions/sqlSignature';
import type { SqlColumnFacts, SqlCompletionSource, SqlRelationRef } from './sqlCompletion';
import { relationColumns as columnsOfRelation } from './sqlOutputs';
import { analyzeScope, type SqlScopeRelation } from './sqlScope';
import { qualifierBefore } from './sqlSuggest';

export interface SqlHover {
  /** The hovered name, as UTF-16 offsets. */
  start: number;
  end: number;
  lines: string[];
}

/** The most enum labels a hover lists. */
const LABELS_SHOWN = 12;

/** The clauses whose names are relations and their aliases. */
const RELATION_CLAUSES = new Set(['from', 'join-target', 'table-target']);

/** The words after which a name in FROM or JOIN is the relation, not its alias. */
const BEFORE_RELATION = new Set(['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE', 'ONLY', 'USING']);

const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

/** Text from the database as plain Markdown text: every mark escaped, a line break kept. */
export const plainText = (text: string) =>
  text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\r?\n/g, '  \n');

const refOf = (relation: SqlScopeRelation): SqlRelationRef => ({
  ...(relation.schema === undefined ? {} : { schema: relation.schema }),
  name: relation.name
});

/** The lines of a function's overloads: each signature, then the first one's doc. */
const functionLines = (overloads: readonly SqlFunction[]): string[] => [
  ...overloads.map((fn) => code(signatureOf(fn))),
  overloads[0]?.doc ?? ''
];

function columnLines(
  column: SqlColumnFacts,
  owner: string,
  links: SqlCompletionSource['linksOf'],
  ref: SqlRelationRef | null
): string[] {
  const marks: string[] = [];
  if (column.primaryKey) marks.push('PK');
  for (const link of (ref && links?.(ref)) ?? []) {
    if (link.kind !== 'foreign-key' || !link.columns.includes(column.name)) continue;
    marks.push(`FK -> ${plainText(`${link.other.name}(${link.otherColumns.join(', ')})`)}`);
  }
  if (column.notNull && !column.primaryKey) marks.push('NOT NULL');
  if (column.default !== undefined) marks.push(`default ${code(column.default)}`);
  if (column.identity) {
    marks.push(`identity ${column.identity === 'always' ? 'always' : 'by default'}`);
  }
  if (column.generated) marks.push('generated');
  const lines = [`${code(`${owner}.${column.name}`)}: ${code(column.type || 'unknown type')}`];
  if (marks.length > 0) lines.push(marks.join(' · '));
  if (column.values && column.values.length > 0) {
    const shown = column.values.slice(0, LABELS_SHOWN).map((label) => `'${label}'`);
    const more =
      column.values.length > LABELS_SHOWN
        ? `, and ${column.values.length - LABELS_SHOWN} more`
        : '';
    lines.push(`Values: ${plainText(shown.join(', '))}${more}`);
  }
  if (column.comment) lines.push(plainText(column.comment));
  return lines;
}

/** The hover at `offset` of `text`, or null. */
export function hoverAt(
  text: string,
  offset: number,
  source: SqlCompletionSource,
  dialect: SqlDialect
): SqlHover | null {
  const tokens = lexSql(text, dialect);
  const at = tokens.find((token) => token.start <= offset && offset < token.end);
  if (!at || (at.kind !== 'word' && at.kind !== 'quoted') || at.open) return null;
  const name = at.kind === 'word' && dialect === 'postgresql' ? at.value.toLowerCase() : at.value;
  const range = { start: at.start, end: at.end };
  const index = tokens.indexOf(at);
  const next = tokens[index + 1];
  let previous: SqlToken | undefined;
  for (let i = index - 1; i >= 0 && !previous; i--) {
    if (tokens[i]?.kind !== 'comment') previous = tokens[i];
  }

  // A function call; `x IN (...)` and `INSERT INTO t (...)` go on as names.
  if (next?.kind === 'open' && next.text === '(' && namesCall(tokens, index)) {
    const overloads = functionsNamed(dialect, at.value);
    return overloads.length === 0 ? null : { ...range, lines: functionLines(overloads) };
  }

  const scope = analyzeScope(text, at.start, dialect, tokens);
  const columnsOf = (ref: SqlRelationRef) => {
    const columns = source.columnsOf?.(ref);
    if (columns === undefined) source.load?.([ref]);
    return columns;
  };
  /**
   * The columns of a relation of the scope: a table's from the loader, a CTE's or a subquery's
   * from its body. `undefined` while a source loads; null when they cannot be told.
   */
  const relationColumns = (
    relation: SqlScopeRelation
  ): readonly SqlColumnFacts[] | null | undefined =>
    columnsOfRelation(relation, scope, text, dialect, columnsOf);
  const columnHover = (relation: SqlScopeRelation, column: SqlColumnFacts, owner: string) => ({
    ...range,
    lines: columnLines(
      column,
      owner,
      source.linksOf,
      relation.kind === 'table' ? refOf(relation) : null
    )
  });

  /** The lines of a relation the block names, or null while its columns are not loaded. */
  const relationHover = (relation: SqlScopeRelation, asAlias: boolean): SqlHover | null => {
    const shown = relation.alias ?? relation.name;
    if (relation.kind !== 'table') {
      return {
        ...range,
        lines: [`${code(shown)}: ${relation.kind === 'cte' ? 'CTE' : 'subquery'}`]
      };
    }
    const ref = refOf(relation);
    const columns = columnsOf(ref);
    if (columns === undefined) return null;
    const keys = columns.filter((c) => c.primaryKey).map((c) => c.name);
    const target = source.resolve?.(ref);
    const full = target ? `${target.schema}.${target.name}` : relation.name;
    const lines = [
      asAlias ? `${code(name)}: alias of ${code(full)}` : code(full),
      `${columns.length} columns${keys.length > 0 ? ` · PK (${plainText(keys.join(', '))})` : ''}`
    ];
    const comment = source.commentOf?.(ref);
    if (comment) lines.push(plainText(comment));
    return { ...range, lines };
  };
  const byAlias = (alias: string) => scope.relations.find((r) => r.alias === alias);
  const byName = (relationName: string) =>
    scope.relations.find((r) => r.kind !== 'derived' && r.name === relationName);

  const qualifier = qualifierBefore(text, at.start, dialect, tokens);
  if (qualifier && qualifier.length > 0) {
    const last = qualifier[qualifier.length - 1] as string;
    // A relation with its schema: `FROM public.orders`.
    const named = scope.relations.find(
      (r) => r.kind === 'table' && r.schema === last && r.name === name
    );
    if (named) return relationHover(named, false);
    // A qualified column: `o.customer_id`, `public.orders.id`, a CTE's `r.total`.
    const relation =
      qualifier.length >= 2
        ? ({
            schema: qualifier[qualifier.length - 2],
            name: last,
            kind: 'table',
            depth: 0
          } as SqlScopeRelation)
        : (byAlias(last) ?? scope.relations.find((r) => !r.alias && r.name === last));
    if (!relation) return null;
    const column = relationColumns(relation)?.find((c) => c.name === name);
    return column ? columnHover(relation, column, last) : null;
  }

  // In FROM or JOIN: the name after a keyword or a comma is the relation, the word after it is its
  // alias, so `FROM t x JOIN u t` shows `t` in `FROM t` as the table t.
  if (RELATION_CLAUSES.has(scope.clause)) {
    const declares =
      (previous?.kind === 'symbol' && previous.text === ',') ||
      BEFORE_RELATION.has(keywordOf(previous) ?? '');
    if (declares) {
      const relation = scope.relations.find((r) => r.kind !== 'derived' && r.name === name);
      return relation
        ? relationHover({ ...relation, alias: undefined } as SqlScopeRelation, false)
        : null;
    }
    const relation = byAlias(name);
    return relation ? relationHover(relation, true) : null;
  }

  // A qualifier, `o` in `o.id`: the relation it names.
  if (next?.kind === 'symbol' && next.text === '.') {
    const relation = byAlias(name) ?? byName(name);
    return relation ? relationHover(relation, relation.alias === name) : null;
  }

  // A bare column: the one relation of the caret's block that has it. A CTE or a subquery counts
  // too, and a relation whose columns are not known yet may have it, so it gives no hover.
  const owners: Array<{ relation: SqlScopeRelation; column: SqlColumnFacts }> = [];
  let unknown = false;
  for (const relation of scope.relations) {
    if (relation.depth !== 0) continue;
    const columns = relationColumns(relation);
    if (columns === undefined || columns === null) unknown = true;
    const column = columns?.find((c) => c.name === name);
    if (column) owners.push({ relation, column });
  }
  if (owners.length > 1 || unknown) return null;
  const owner = owners[0];
  if (owner) {
    return columnHover(owner.relation, owner.column, owner.relation.alias ?? owner.relation.name);
  }
  // No column has the name: an alias or a relation (a whole row), else a keyword-like function.
  const relation = byAlias(name) ?? byName(name);
  if (relation) return relationHover(relation, relation.alias === name);
  if (at.kind !== 'word') return null;
  const words = functionsNamed(dialect, at.value).filter((fn) => fn.kind === 'keyword-like');
  return words.length > 0 ? { ...range, lines: functionLines(words) } : null;
}
