/**
 * The kinds of ClickHouse's Explain, named as a request's one option: Plan (the default; `EXPLAIN
 * PLAN` with indexes as JSON), Analyze (`EXPLAIN ANALYZE`, which runs the query), Pipeline and
 * Syntax (text, shown as rows, read by no plan view). No option means Plan (older results name
 * none). The prefixes live here because the client needs them at boot and loads the readers
 * (`clickhousePlan.ts`, `clickhouseAnalyze.ts`) only with the first plan
 * (`.wiki/decisions/boot-critical-path.md`). The prefix always comes from this list, never from the
 * window's text; Analyze runs only where the probe allowed it
 * (`ClickhouseRunInsights.explainAnalyzeSupport`: 26.8 for a SELECT, not 26.3).
 */
import type { SqlExplainRequest } from '../sql/sqlExplain';
import type { SqlResult } from '../sql/sqlResult';

/** The text Explain puts before a read. */
export const CLICKHOUSE_EXPLAIN_PREFIX =
  'EXPLAIN PLAN indexes = 1, projections = 1, sorting = 1, json = 1 ';

/** The text an `EXPLAIN ANALYZE` puts before a read. */
export const CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX = 'EXPLAIN ANALYZE ';

type ClickhouseExplainKind = 'PLAN' | 'ANALYZE' | 'PIPELINE' | 'SYNTAX';

/** One kind of the Explain menu. */
export interface ClickhouseExplainKindEntry {
  kind: ClickhouseExplainKind;
  label: string;
  description: string;
  request: SqlExplainRequest;
  /** The text Explain puts before the statement. */
  prefix: string;
}

/** The kinds in the menu's order. */
export const CLICKHOUSE_EXPLAIN_KINDS: readonly ClickhouseExplainKindEntry[] = [
  {
    kind: 'PLAN',
    label: 'Plan',
    description: 'The steps, and the parts and granules each index selects. Nothing runs.',
    request: { mode: 'estimate', options: ['PLAN'] },
    prefix: CLICKHOUSE_EXPLAIN_PREFIX
  },
  {
    kind: 'ANALYZE',
    label: 'Analyze',
    description: 'Runs the query to measure the rows and the time of each step.',
    request: { mode: 'analyze', options: ['ANALYZE'] },
    prefix: CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX
  },
  {
    kind: 'PIPELINE',
    label: 'Pipeline',
    description: 'The processors and the threads that would run the query, as text.',
    request: { mode: 'estimate', options: ['PIPELINE'] },
    prefix: 'EXPLAIN PIPELINE '
  },
  {
    kind: 'SYNTAX',
    label: 'Syntax',
    description: 'The query as the server rewrites it before it plans it, as text.',
    request: { mode: 'estimate', options: ['SYNTAX'] },
    prefix: 'EXPLAIN SYNTAX '
  }
];

const PLAN = CLICKHOUSE_EXPLAIN_KINDS[0] as ClickhouseExplainKindEntry;

/** The request of a Plan, the default. */
export const CLICKHOUSE_EXPLAIN_PLAN: SqlExplainRequest = PLAN.request;

/** The kind of a request: Plan for none, or for a request with no option. */
export function clickhouseExplainKindOf(
  request: SqlExplainRequest | undefined
): ClickhouseExplainKindEntry | null {
  if (request === undefined) return PLAN;
  const words = request.options.length === 0 ? ['PLAN'] : request.options;
  if (words.length !== 1) return null;
  const entry = CLICKHOUSE_EXPLAIN_KINDS.find((each) => each.kind === words[0]);
  return entry !== undefined && entry.request.mode === request.mode ? entry : null;
}

/**
 * Whether a result has the shape of an Explain's answer: one `explain` column. The client loads
 * the plan's readers (`clickhousePlan.ts`, `clickhouseAnalyze.ts`) for such a result, and they tell
 * a plan of Plan or Analyze from the text of Pipeline or Syntax, which no plan view reads.
 */
export function isClickhouseExplainShape(result: SqlResult | null): boolean {
  if (result?.providerId !== 'clickhouse' || result.payload?.kind !== 'tabular') return false;
  const { columns } = result.payload;
  return columns.length === 1 && columns[0]?.name === 'explain';
}

/** The text of a request that names no kind of the list. */
export const UNKNOWN_CLICKHOUSE_EXPLAIN_TEXT =
  'ClickHouse Explain is a Plan, Analyze, Pipeline or Syntax.';

/** The text of Analyze on a server whose probe did not answer `supported`. */
export const CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT =
  'This ClickHouse server has no EXPLAIN ANALYZE. Choose Plan in the Explain menu.';

/** The text of Analyze when the probe could not ask the server. */
export const CLICKHOUSE_ANALYZE_UNKNOWN_TEXT =
  'Monghoul could not check that this server has EXPLAIN ANALYZE. Try again, or choose Plan.';
