/**
 * What `providerTabs.prepareWriteReview` answers, for every SQL engine: a single-use token for the
 * next Run, and the facts the confirm shows. The token lives 60 seconds. `reasons` are the
 * engine's reason codes; `reasonLabels` are their labels, which the confirm shows. A review with no labels shows PostgreSQL's label of each code, or the code.
 */
export interface SqlWriteReview {
  token: string;
  expiresAt: number;
  /** The exact text the Run sends. */
  text: string;
  /**
   * The values the write binds, in order: the user approves them with the
   * text. PostgreSQL names `1`, `2`; ClickHouse the parameter's name. NULL is null.
   */
  parameters?: Array<{ name: string; text: string | null }>;
  command: string;
  statementClass: 'dml' | 'ddl';
  reasons: string[];
  /** The labels of `reasons`, in their order; the sidecar always sends them. */
  reasonLabels?: string[];
  /** The profile's write protection asks too. */
  writeProtected: boolean;
  connectionName: string;
  database: string;
  /**
   * The schema of the statement's targets, the draft's schema for a name with no schema;
   * null when the sidecar cannot name it.
   */
  schema: string | null;
  /**
   * A script's review: how many statements it runs, how many of them write, and
   * whether they run in the tab's transaction.
   */
  script?: { statements: number; writes: number; session?: boolean };
}
