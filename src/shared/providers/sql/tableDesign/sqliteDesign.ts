/**
 * SQLite's statements of the table dialogs: CREATE TABLE, ALTER TABLE ... ADD COLUMN, CREATE INDEX
 * and ANALYZE, on the connection's own file (`main`), as the tree actions name it
 * (`sqliteTreeAction.ts`). The text is the final layout. Pure.
 *
 * SQLite's rules the builder holds: an AUTOINCREMENT column is the one INTEGER PRIMARY KEY of a
 * rowid table; WITHOUT ROWID needs a primary key; a STRICT table's column takes INT, INTEGER, REAL,
 * TEXT, BLOB or ANY; ADD COLUMN takes no PRIMARY KEY, no UNIQUE, no NOT NULL without a default, and
 * only a constant default: a literal, alone or in brackets (no CURRENT_TIME, CURRENT_DATE,
 * CURRENT_TIMESTAMP and no operator or function in brackets).
 */
import { quoteSqliteName } from '../../sqlite/sqliteQuote';
import { lexSql } from '../sqlTokens';
import { SQLITE_STRICT_TYPES } from './columnTypes';
import {
  checkFragment,
  checkName,
  DESIGN_MAX_COLUMNS,
  DESIGN_MAX_KEYS,
  duplicateNames
} from './fragments';
import type {
  AddColumnDesign,
  ColumnDesign,
  CreateIndexDesign,
  CreateTableDesign,
  DesignResult,
  FieldProblem,
  MaintenanceDesign,
  TableDesign
} from './tableDesign.types';

/** The main file's object, never a TEMP one of the same name. */
const inMain = (name: string) => `main.${quoteSqliteName(name)}`;

const TIME_DEFAULTS = /^(CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i;
const WORD_LITERALS = /^(NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i;

/**
 * Whether SQLite takes `text` as a default with no brackets: a string, a number, a signed number,
 * a blob literal such as X'00', NULL, TRUE, FALSE or a CURRENT_ word. Any other expression needs
 * brackets.
 */
export function isPlainSqliteDefault(text: string): boolean {
  const tokens = lexSql(text.trim(), 'sqlite').filter((token) => token.kind !== 'comment');
  const [first, second] = tokens;
  if (tokens.length === 1 && first !== undefined) {
    if (first.kind === 'string' || first.kind === 'number') return true;
    return first.kind === 'word' && WORD_LITERALS.test(first.text);
  }
  if (tokens.length === 2 && first !== undefined && second !== undefined) {
    // A blob literal: an X and a string of hex pairs with nothing between them.
    if (first.kind === 'word' && /^x$/i.test(first.text)) {
      return (
        second.kind === 'string' &&
        second.start === first.end &&
        /^'([0-9a-f]{2})*'$/i.test(second.text)
      );
    }
    return (
      first.kind === 'symbol' &&
      (first.text === '-' || first.text === '+') &&
      second.kind === 'number'
    );
  }
  return false;
}

/**
 * `text` with the brackets that wrap all of it taken off, or null when the text is not wrapped
 * (`(1) + (2)` is not).
 */
function insideBrackets(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return null;
  const tokens = lexSql(trimmed, 'sqlite').filter((token) => token.kind !== 'comment');
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth === 0 && index < tokens.length - 1) return null;
  }
  return depth === 0 ? trimmed.slice(1, -1) : null;
}

/**
 * Whether ADD COLUMN takes `text` as a default on a table with rows: a plain literal, with no
 * CURRENT_ word, in any number of brackets. SQLite refuses a bracketed operator or function there
 * (`(1+1)`, `(random())`, `(CURRENT_TIMESTAMP)`), and a table with no rows hides that.
 */
function isConstantSqliteDefault(text: string): boolean {
  const inner = insideBrackets(text);
  if (inner !== null) return isConstantSqliteDefault(inner);
  return isPlainSqliteDefault(text) && !TIME_DEFAULTS.test(text.trim());
}

function defaultText(text: string): string {
  const trimmed = text.trim();
  return isPlainSqliteDefault(trimmed) || insideBrackets(trimmed) !== null
    ? trimmed
    : `(${trimmed})`;
}

function columnProblems(
  problems: FieldProblem[],
  column: ColumnDesign,
  path: string,
  strict: boolean
): void {
  checkName(problems, `${path}.name`, column.name, 'sqlite');
  const type = column.type.trim();
  checkFragment(problems, `${path}.type`, type, 'sqlite', { single: true });
  if (strict && !SQLITE_STRICT_TYPES.has(type.toUpperCase())) {
    problems.push({
      path: `${path}.type`,
      message: 'A strict table takes INT, INTEGER, REAL, TEXT, BLOB or ANY.'
    });
  }
  checkFragment(problems, `${path}.defaultExpression`, column.defaultExpression, 'sqlite', {
    single: true
  });
  const ref = column.references;
  if (ref !== null) {
    if (ref.table === '')
      problems.push({
        path: `${path}.references.table`,
        message: 'Enter a table.',
        required: true
      });
    if (ref.column === '') {
      problems.push({
        path: `${path}.references.column`,
        message: 'Enter a column.',
        required: true
      });
    }
  }
}

function columnText(column: ColumnDesign, singleKey: boolean): string {
  const parts = [quoteSqliteName(column.name)];
  if (column.type.trim() !== '') parts.push(column.type.trim());
  if (column.primaryKey && singleKey) {
    parts.push(column.autoincrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY');
  }
  // A primary key column is NOT NULL here, as on the other engines: SQLite's old rowid tables
  // would take a NULL key otherwise.
  if (!column.nullable || column.primaryKey) parts.push('NOT NULL');
  if (column.defaultExpression.trim() !== '') {
    parts.push(`DEFAULT ${defaultText(column.defaultExpression)}`);
  }
  if (column.unique && !column.primaryKey) parts.push('UNIQUE');
  const ref = column.references;
  if (ref !== null) {
    parts.push(`REFERENCES ${quoteSqliteName(ref.table)} (${quoteSqliteName(ref.column)})`);
  }
  return parts.join(' ');
}

function createTable(design: CreateTableDesign): DesignResult {
  const problems: FieldProblem[] = [];
  const strict = design.strict === true;
  checkName(problems, 'name', design.name, 'sqlite');
  if (design.columns.length === 0)
    problems.push({ path: 'columns', message: 'Add a column.', required: true });
  if (design.columns.length > DESIGN_MAX_COLUMNS) {
    problems.push({
      path: 'columns',
      message: `A table can have at most ${DESIGN_MAX_COLUMNS} columns here.`
    });
  }
  design.columns.forEach((column, index) => {
    columnProblems(problems, column, `columns.${index}`, strict);
  });
  duplicateNames(
    problems,
    design.columns.map((column) => column.name),
    (index) => `columns.${index}.name`,
    'sqlite',
    'column'
  );
  const keys = design.columns.filter((column) => column.primaryKey);
  design.columns.forEach((column, index) => {
    if (!column.autoincrement) return;
    const rowidKey =
      column.primaryKey &&
      keys.length === 1 &&
      column.type.trim().toUpperCase() === 'INTEGER' &&
      design.withoutRowid !== true;
    if (!rowidKey) {
      problems.push({
        path: `columns.${index}.autoincrement`,
        message: 'Autoincrement needs the one INTEGER primary key of a table with a rowid.'
      });
    }
  });
  if (design.withoutRowid === true && keys.length === 0) {
    problems.push({
      path: 'withoutRowid',
      message: 'A table without a rowid needs a primary key.'
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  const lines = design.columns.map((column) => columnText(column, keys.length === 1));
  if (keys.length > 1) {
    lines.push(`PRIMARY KEY (${keys.map((column) => quoteSqliteName(column.name)).join(', ')})`);
  }
  const options = [
    ...(strict ? ['STRICT'] : []),
    ...(design.withoutRowid === true ? ['WITHOUT ROWID'] : [])
  ];
  const head = `CREATE TABLE ${design.ifNotExists ? 'IF NOT EXISTS ' : ''}${inMain(design.name)}`;
  const tail = options.length > 0 ? `) ${options.join(', ')}` : ')';
  return {
    ok: true,
    text: `${head} (\n${lines.map((line) => `  ${line}`).join(',\n')}\n${tail}`,
    command: 'CREATE TABLE'
  };
}

function addColumn(design: AddColumnDesign): DesignResult {
  const problems: FieldProblem[] = [];
  const column = design.column;
  columnProblems(problems, column, 'column', design.strict === true);
  if (column.primaryKey) {
    problems.push({
      path: 'column.primaryKey',
      message: 'SQLite cannot add a primary key column.'
    });
  }
  if (column.unique) {
    problems.push({ path: 'column.unique', message: 'SQLite cannot add a UNIQUE column.' });
  }
  const fallback = column.defaultExpression.trim();
  if (!column.nullable && (fallback === '' || /^NULL$/i.test(fallback))) {
    problems.push({
      path: 'column.defaultExpression',
      message: 'A NOT NULL column needs a default that is not NULL.'
    });
  }
  if (fallback !== '' && !isConstantSqliteDefault(fallback)) {
    problems.push({
      path: 'column.defaultExpression',
      message: "Add Column takes a constant default only, such as 0 or 'new'."
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    text: `ALTER TABLE ${inMain(design.target.table)}\n  ADD COLUMN ${columnText(column, false)}`,
    command: 'ALTER TABLE'
  };
}

function createIndex(design: CreateIndexDesign): DesignResult {
  const problems: FieldProblem[] = [];
  checkName(problems, 'name', design.name, 'sqlite');
  if (design.keys.length === 0)
    problems.push({ path: 'keys', message: 'Add a column.', required: true });
  if (design.keys.length > DESIGN_MAX_KEYS) {
    problems.push({
      path: 'keys',
      message: `An index can have at most ${DESIGN_MAX_KEYS} keys here.`
    });
  }
  design.keys.forEach((key, index) => {
    const path = `keys.${index}.value`;
    if (key.value.trim() === '')
      problems.push({ path, message: 'Enter a column or an expression.', required: true });
    else if (key.kind === 'expression') checkFragment(problems, path, key.value, 'sqlite');
  });
  checkFragment(problems, 'where', design.where, 'sqlite');
  if (problems.length > 0) return { ok: false, problems };
  const keys = design.keys.map((key) => {
    const text = key.kind === 'column' ? quoteSqliteName(key.value) : `(${key.value.trim()})`;
    return key.direction === 'desc' ? `${text} DESC` : text;
  });
  // The schema goes on the index's name; the table's name takes none (SQLite's grammar).
  const lines = [
    `CREATE ${design.unique ? 'UNIQUE ' : ''}INDEX ${inMain(design.name)} ON ${quoteSqliteName(design.target.table)} (${keys.join(', ')})`
  ];
  if (design.where.trim() !== '') lines.push(`  WHERE (${design.where.trim()})`);
  return { ok: true, text: lines.join('\n'), command: 'CREATE INDEX' };
}

function maintenance(design: MaintenanceDesign): DesignResult {
  if (design.action !== 'analyze') {
    const verb = design.action === 'vacuum' ? 'Vacuum' : 'Optimize Table';
    return {
      ok: false,
      problems: [{ path: 'action', message: `${verb} is not a SQLite table action.` }]
    };
  }
  return { ok: true, text: `ANALYZE ${inMain(design.target.table)}`, command: 'ANALYZE' };
}

/** The SQLite statement of a design, or its problems. */
export function sqliteDesignStatement(design: TableDesign): DesignResult {
  if (design.target.providerId !== 'sqlite') {
    return { ok: false, problems: [{ path: 'target', message: 'This design is not SQLite’s.' }] };
  }
  switch (design.action) {
    case 'create-table':
      return createTable(design);
    case 'add-column':
      return addColumn(design);
    case 'create-index':
      return createIndex(design);
    case 'materialize-index':
      return {
        ok: false,
        problems: [{ path: 'action', message: 'SQLite builds an index when it creates it.' }]
      };
    default:
      return maintenance(design);
  }
}
