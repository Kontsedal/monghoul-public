/**
 * The options of PostgreSQL's Explain. The sidecar checks the window's request against this list
 * before building the prefix, which holds only these words (`name`), never sent text; FORMAT JSON
 * is always last. A data change is never analyzed: it gets the estimate and loses the measuring
 * options (`postgresqlExplainRequestFor`). An option the server lacks is refused before running
 * (`postgresqlExplainVersionRefusal`, against `server_version_num`), also for a typed EXPLAIN.
 * GENERIC_PLAN (16+) is left out: the app binds values in the extended protocol, where a `$1` with
 * no value fails ("bind message supplies 0 parameters", seen on 15 and 18).
 */
import type { SqlExplainMode, SqlExplainRequest } from '../sql/sqlExplain';
import { EXPLAIN_ANALYZE, EXPLAIN_ESTIMATE } from './postgresqlExplain';

/** One option of the Explain menu. */
export interface PostgresqlExplainOption {
  /** The option's words in a request and in the statement. */
  name: 'BUFFERS' | 'VERBOSE' | 'SETTINGS' | 'WAL' | 'TIMING OFF' | 'SERIALIZE' | 'MEMORY';
  /** The option's name in the parse tree, as PostgreSQL's parser writes it. */
  key: string;
  label: string;
  /** What the option adds to the plan, in one line. */
  description: string;
  /** The first `server_version_num` that has the option; absent: every version the app runs. */
  since?: number;
  /** The option measures the run, so it needs Analyze. */
  analyzeOnly?: true;
  /** The first version that takes the option without ANALYZE (BUFFERS plans with no run from 13). */
  estimateSince?: number;
}

/** The options in the order the prefix writes them. */
export const POSTGRESQL_EXPLAIN_OPTIONS: readonly PostgresqlExplainOption[] = [
  {
    name: 'BUFFERS',
    key: 'buffers',
    label: 'Buffers',
    description: 'The blocks each step read from the cache and from disk.',
    estimateSince: 130000
  },
  {
    name: 'VERBOSE',
    key: 'verbose',
    label: 'Verbose',
    description: 'The output columns of each step, with schema names.'
  },
  {
    name: 'SETTINGS',
    key: 'settings',
    label: 'Settings',
    description: 'The planner settings that differ from their defaults.',
    since: 120000
  },
  {
    name: 'WAL',
    key: 'wal',
    label: 'WAL',
    description: 'The write-ahead log records each step wrote.',
    since: 130000,
    analyzeOnly: true
  },
  {
    name: 'TIMING OFF',
    key: 'timing',
    label: 'Row counts only',
    description: 'No time for each step, so the run has less overhead.',
    analyzeOnly: true
  },
  {
    name: 'SERIALIZE',
    key: 'serialize',
    label: 'Serialization',
    description: 'The time and the size of the rows as the client gets them.',
    since: 170000,
    analyzeOnly: true
  },
  {
    name: 'MEMORY',
    key: 'memory',
    label: 'Planner memory',
    description: 'The memory the planner used.',
    since: 170000
  }
];

/** The text of an option a request names that the list does not have. */
export const unknownExplainOptionText = (word: string) => `Explain has no option ${word}.`;

/** The text of an option that measures a run, in an estimate. */
const explainOptionNeedsAnalyzeText = (option: PostgresqlExplainOption) =>
  `${option.label} needs Analyze, because it measures the run.`;

/** The outcome of a wanted request: the request the statement sends, or why it is refused. */
export type PostgresqlExplainOutcome =
  | {
      request: SqlExplainRequest;
      /** A data change asked for Analyze and gets the estimate. */
      estimateOfWrite: boolean;
    }
  | { refused: string };

/**
 * The request a statement of `statementClass` sends for `wanted`. With no `wanted`, a read takes
 * ANALYZE and BUFFERS and a data change the estimate. An unknown option, and an option that
 * measures a run in an estimate, are refused. A data change asked for Analyze gets the estimate:
 * the options that measure a run go, and BUFFERS too, which came with Analyze.
 */
export function postgresqlExplainRequestFor(
  wanted: SqlExplainRequest | undefined,
  statementClass: 'read' | 'dml'
): PostgresqlExplainOutcome {
  if (wanted === undefined) {
    return {
      request: statementClass === 'read' ? EXPLAIN_ANALYZE : EXPLAIN_ESTIMATE,
      estimateOfWrite: false
    };
  }
  const picked = new Set<PostgresqlExplainOption>();
  for (const word of wanted.options) {
    // The mode says ANALYZE; the word in the options is the same fact.
    if (word === 'ANALYZE') continue;
    const option = POSTGRESQL_EXPLAIN_OPTIONS.find((each) => each.name === word);
    if (option === undefined) return { refused: unknownExplainOptionText(word) };
    picked.add(option);
  }
  if (wanted.mode === 'estimate') {
    const needs = [...picked].find((option) => option.analyzeOnly);
    if (needs) return { refused: explainOptionNeedsAnalyzeText(needs) };
  }
  const estimateOfWrite = wanted.mode === 'analyze' && statementClass !== 'read';
  const mode: SqlExplainMode = estimateOfWrite ? 'estimate' : wanted.mode;
  const kept = POSTGRESQL_EXPLAIN_OPTIONS.filter(
    (option) =>
      picked.has(option) && !(estimateOfWrite && (option.analyzeOnly || option.name === 'BUFFERS'))
  );
  return {
    request: {
      mode,
      options: [...(mode === 'analyze' ? ['ANALYZE'] : []), ...kept.map((option) => option.name)]
    },
    estimateOfWrite
  };
}

/** The first version that takes `option` in `mode`, or undefined for every version. */
export function postgresqlExplainOptionSince(
  option: PostgresqlExplainOption,
  mode: SqlExplainMode
): number | undefined {
  const since = Math.max(option.since ?? 0, mode === 'estimate' ? (option.estimateSince ?? 0) : 0);
  return since === 0 ? undefined : since;
}

/** The major version of a `server_version_num`: 170002 is 17. */
export const postgresqlMajorOf = (serverVersion: number): number =>
  Math.floor(serverVersion / 10000);

/**
 * The first option of a parsed EXPLAIN that `serverVersion` does not have, by its parse-tree
 * names (`options`, lower case), or null. `feature` names it for the refusal.
 */
export function postgresqlExplainVersionRefusal(
  options: readonly string[],
  serverVersion: number
): { feature: string; minimumVersion: number } | null {
  const mode: SqlExplainMode =
    options.includes('analyze') || options.includes('analyse') ? 'analyze' : 'estimate';
  for (const option of POSTGRESQL_EXPLAIN_OPTIONS) {
    if (!options.includes(option.key)) continue;
    const since = postgresqlExplainOptionSince(option, mode);
    if (since !== undefined && serverVersion < since) {
      const word = option.key.toUpperCase();
      const without = option.since === undefined || since > option.since ? ' without ANALYZE' : '';
      return { feature: `EXPLAIN option ${word}${without}`, minimumVersion: since };
    }
  }
  return null;
}
