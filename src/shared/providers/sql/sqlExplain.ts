/**
 * The Explain request of a run: what the sidecar asked the server for. The sidecar puts it on
 * the run's result and on the run's answer, so the plan view reads the mode and the options, and
 * a rerun asks for the same plan. `estimate` plans the statement and runs nothing. `analyze` runs
 * the statement to measure it (PostgreSQL's ANALYZE of a read). `options` are the engine's words,
 * as the statement sent them: `['ANALYZE', 'BUFFERS']`.
 */
export type SqlExplainMode = 'estimate' | 'analyze';

export interface SqlExplainRequest {
  mode: SqlExplainMode;
  options: string[];
}

/** The most options one request names, and the longest option. */
export const SQL_EXPLAIN_OPTIONS_MAX = 16;
export const SQL_EXPLAIN_OPTION_LENGTH_MAX = 32;

/**
 * What a connection's server takes of Explain. The Explain menu reads it and turns off
 * an option the server does not have. `serverVersion` is PostgreSQL's `server_version_num`, or
 * null when the sidecar did not read it. `analyze` is the answer of ClickHouse's `EXPLAIN ANALYZE`
 * probe, and it is absent for another engine.
 */
export interface SqlExplainSupport {
  serverVersion: number | null;
  analyze?: 'supported' | 'unsupported' | 'unknown';
}
