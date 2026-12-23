/**
 * The designs of the SQL table dialogs: the form's values, never SQL. A pure builder per engine
 * turns a design into one statement. The renderer calls it for the preview and for Open as Draft,
 * and the sidecar calls it again in `prepareDesign` and `executeDesign`, so the text the user sees
 * is the text that runs.
 */

/** The engines the table dialogs serve. */
export type TableDesignEngine = 'postgresql' | 'sqlite' | 'clickhouse';

/** Where a new table goes. SQLite has one database, `main`, and no schema. */
export type DesignTarget =
  | { providerId: 'postgresql'; database: string; schema: string }
  | { providerId: 'clickhouse'; database: string }
  | { providerId: 'sqlite' };

export type TableTarget = DesignTarget & { table: string };

/** A column's foreign key. `schema` is PostgreSQL's; empty means the table's own schema. */
interface ColumnReference {
  schema: string;
  table: string;
  column: string;
}

export type ColumnIdentity = 'none' | 'always' | 'by-default';

/** ClickHouse's kind of a column's default expression. */
type ColumnDefaultKind = 'DEFAULT' | 'MATERIALIZED' | 'ALIAS';

/**
 * One column. `type` and `defaultExpression` are raw SQL text that the fragment check holds to one
 * piece (`fragments.ts`). The engine fields are present only on their engine.
 */
export interface ColumnDesign {
  name: string;
  type: string;
  nullable: boolean;
  /** Raw SQL, empty for none. */
  defaultExpression: string;
  primaryKey: boolean;
  unique: boolean;
  references: ColumnReference | null;
  /** PostgreSQL. */
  identity?: ColumnIdentity;
  /** SQLite: only with an INTEGER primary key of one column. */
  autoincrement?: boolean;
  /** ClickHouse. */
  defaultKind?: ColumnDefaultKind;
  codec?: string;
  comment?: string;
}

export interface CreateTableDesign {
  action: 'create-table';
  target: DesignTarget;
  name: string;
  columns: ColumnDesign[];
  ifNotExists: boolean;
  /** SQLite. */
  strict?: boolean;
  withoutRowid?: boolean;
  /** ClickHouse. Raw text, except `engine`, which is a name. */
  engine?: string;
  engineParameters?: string;
  orderBy?: string;
  partitionBy?: string;
  primaryKey?: string;
  ttl?: string;
  settings?: string;
  comment?: string;
}

/** Where ClickHouse puts an added column. */
export type ColumnPosition =
  { kind: 'last' } | { kind: 'first' } | { kind: 'after'; column: string };

export interface AddColumnDesign {
  action: 'add-column';
  target: TableTarget;
  column: ColumnDesign;
  /** ClickHouse. */
  position?: ColumnPosition;
  /** SQLite: the table is STRICT, so the column's type must be one a strict table takes. */
  strict?: boolean;
}

/**
 * One key of an index: a column, which the builder quotes, or an expression, which it puts in
 * brackets as written. The dialog makes a column key when the text equals a listed column.
 */
export interface IndexKey {
  kind: 'column' | 'expression';
  /** The column's name, or the expression's raw text. */
  value: string;
  /** PostgreSQL B-tree and SQLite. */
  direction: 'asc' | 'desc';
  /** PostgreSQL B-tree; null for the default. */
  nulls: 'first' | 'last' | null;
}

export type PostgresqlIndexMethod = 'btree' | 'hash' | 'gin' | 'gist' | 'spgist' | 'brin';

export interface CreateIndexDesign {
  action: 'create-index';
  target: TableTarget;
  /** Empty: the server names it (PostgreSQL). SQLite and ClickHouse need one. */
  name: string;
  keys: IndexKey[];
  unique: boolean;
  /** Raw SQL of a partial index's condition, empty for none. PostgreSQL and SQLite. */
  where: string;
  /** PostgreSQL. */
  method?: PostgresqlIndexMethod;
  include?: string[];
  concurrently?: boolean;
  /** ClickHouse's skip index. */
  skipType?: string;
  skipTypeParameters?: string;
  granularity?: number;
}

/** ClickHouse: build a skip index for the data the table already has. A mutation. */
export interface MaterializeIndexDesign {
  action: 'materialize-index';
  target: TableTarget;
  name: string;
}

/** The maintenance rows: PostgreSQL Analyze and Vacuum, ClickHouse Optimize, SQLite Analyze. */
export interface MaintenanceDesign {
  action: 'analyze' | 'vacuum' | 'optimize';
  target: TableTarget;
  /** PostgreSQL `VACUUM (ANALYZE)`. */
  analyze?: boolean;
  /** ClickHouse `OPTIMIZE ... FINAL` and `DEDUPLICATE`. */
  final?: boolean;
  deduplicate?: boolean;
}

export type TableDesign =
  | CreateTableDesign
  | AddColumnDesign
  | CreateIndexDesign
  | MaterializeIndexDesign
  | MaintenanceDesign;

export type TableDesignAction = TableDesign['action'];

/** A field the design gets wrong: `columns.3.name`, and a short sentence. */
export interface FieldProblem {
  path: string;
  message: string;
  /**
   * A required field that is empty, such as the table's name. The dialog shows it after the
   * first Create; every other problem shows at once.
   */
  required?: true;
}

/** The command a design's one statement plans to, as the sidecar checks it. */
export type DesignCommand =
  | 'CREATE TABLE'
  | 'ALTER TABLE'
  | 'ALTER TABLE MATERIALIZE INDEX'
  | 'CREATE INDEX'
  | 'ANALYZE'
  | 'VACUUM'
  | 'OPTIMIZE TABLE';

/** A builder's answer: the one statement, or every problem the design has. */
export type DesignResult =
  { ok: true; text: string; command: DesignCommand } | { ok: false; problems: FieldProblem[] };
