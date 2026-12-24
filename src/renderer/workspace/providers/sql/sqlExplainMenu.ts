/**
 * The Explain menu of a SQL draft, as data: the rows the menu shows and the request each
 * row makes the connection's choice. The main part of the Explain button runs the choice; the
 * menu only changes it. Pure, so a test reads every state with no view.
 *
 * PostgreSQL has a Mode (Estimate or Analyze) and the options. An option that measures a run is
 * off in an estimate, and an option the server's version does not have is off with the version it
 * needs. ClickHouse has one choice of kind: Plan, Analyze (listed only after the probe answered
 * `supported`), Pipeline and Syntax. SQLite has no menu.
 */
import {
  CLICKHOUSE_EXPLAIN_KINDS,
  CLICKHOUSE_EXPLAIN_PLAN,
  clickhouseExplainKindOf
} from '@shared/providers/clickhouse/clickhouseExplain';
import { EXPLAIN_ANALYZE } from '@shared/providers/postgresql/postgresqlExplain';
import {
  POSTGRESQL_EXPLAIN_OPTIONS,
  type PostgresqlExplainOption,
  postgresqlExplainOptionSince,
  postgresqlMajorOf
} from '@shared/providers/postgresql/postgresqlExplainOptions';
import type {
  SqlExplainMode,
  SqlExplainRequest,
  SqlExplainSupport
} from '@shared/providers/sql/sqlExplain';

export type ExplainMenuEngine = 'postgresql' | 'clickhouse';

/** One row of the menu. */
export interface ExplainMenuItem {
  id: string;
  label: string;
  /** What the row does, in one line, under its label. */
  hint: string;
  /** `choice`: one of a group, such as the mode. `option`: an on-off setting. */
  kind: 'choice' | 'option';
  checked: boolean;
  /** Why the row is off; absent for a row that works. */
  disabledReason?: string;
  /** The connection's choice after a click on the row. */
  next: SqlExplainRequest;
}

export interface ExplainMenuSection {
  id: string;
  title: string;
  items: ExplainMenuItem[];
}

export const EXPLAIN_MENU_TEXT = {
  estimate: 'Estimate',
  estimateHint: 'Plans the query. Nothing runs.',
  analyze: 'Analyze',
  analyzeHint: 'Runs the query to measure it. It never runs a data change.',
  needsAnalyze: 'Needs Analyze, because it measures the run.',
  chevron: 'Explain options: the mode and what the plan shows',
  chevronClickhouse: 'Explain options: Plan, Analyze, Pipeline or Syntax',
  analyzeUnsupported: 'This server has no EXPLAIN ANALYZE.'
} as const;

/** The text of an option the server's version does not have. */
export const needsVersionText = (since: number, serverVersion: number) =>
  `Needs PostgreSQL ${postgresqlMajorOf(since)}. This server runs ${postgresqlMajorOf(serverVersion)}.`;

/** The choice of a connection with none saved: the engine's default. */
export function defaultExplainChoice(engine: ExplainMenuEngine): SqlExplainRequest {
  return engine === 'postgresql' ? EXPLAIN_ANALYZE : CLICKHOUSE_EXPLAIN_PLAN;
}

/** The request of a mode and a set of options, in the list's order. */
function postgresqlRequest(
  mode: SqlExplainMode,
  has: (option: PostgresqlExplainOption) => boolean
): SqlExplainRequest {
  return {
    mode,
    options: [
      ...(mode === 'analyze' ? ['ANALYZE'] : []),
      ...POSTGRESQL_EXPLAIN_OPTIONS.filter(has).map((option) => option.name)
    ]
  };
}

/** Why an option is off in `mode` on the server, or undefined when it works. */
function optionOff(
  option: PostgresqlExplainOption,
  mode: SqlExplainMode,
  serverVersion: number | null
): string | undefined {
  if (mode === 'estimate' && option.analyzeOnly) return EXPLAIN_MENU_TEXT.needsAnalyze;
  const since = postgresqlExplainOptionSince(option, mode);
  if (since !== undefined && serverVersion !== null && serverVersion < since) {
    return needsVersionText(since, serverVersion);
  }
  return undefined;
}

function postgresqlMenu(
  choice: SqlExplainRequest,
  support: SqlExplainSupport | null
): ExplainMenuSection[] {
  const serverVersion = support?.serverVersion ?? null;
  const chosen = (option: PostgresqlExplainOption) => choice.options.includes(option.name);
  // A mode keeps the options that work in it, so a switch never asks for a refused one.
  const modeRow = (mode: SqlExplainMode): ExplainMenuItem => ({
    id: `mode-${mode}`,
    label: mode === 'analyze' ? EXPLAIN_MENU_TEXT.analyze : EXPLAIN_MENU_TEXT.estimate,
    hint: mode === 'analyze' ? EXPLAIN_MENU_TEXT.analyzeHint : EXPLAIN_MENU_TEXT.estimateHint,
    kind: 'choice',
    checked: choice.mode === mode,
    next: postgresqlRequest(
      mode,
      (option) => chosen(option) && optionOff(option, mode, serverVersion) === undefined
    )
  });
  const optionRow = (option: PostgresqlExplainOption): ExplainMenuItem => {
    const off = optionOff(option, choice.mode, serverVersion);
    const checked = chosen(option) && off === undefined;
    return {
      id: `option-${option.key}`,
      label: option.label,
      hint: option.description,
      kind: 'option',
      checked,
      ...(off === undefined ? {} : { disabledReason: off }),
      next: postgresqlRequest(choice.mode, (each) =>
        each === option
          ? !checked
          : chosen(each) && optionOff(each, choice.mode, serverVersion) === undefined
      )
    };
  };
  return [
    { id: 'mode', title: 'Mode', items: [modeRow('estimate'), modeRow('analyze')] },
    { id: 'options', title: 'Options', items: POSTGRESQL_EXPLAIN_OPTIONS.map(optionRow) }
  ];
}

function clickhouseMenu(
  choice: SqlExplainRequest,
  support: SqlExplainSupport | null
): ExplainMenuSection[] {
  const current = clickhouseExplainKindOf(choice)?.kind ?? 'PLAN';
  const supported = support?.analyze === 'supported';
  const items = CLICKHOUSE_EXPLAIN_KINDS.flatMap((entry): ExplainMenuItem[] => {
    // Analyze shows once the probe passed; a saved Analyze shows while the probe is not known.
    if (entry.kind === 'ANALYZE' && !supported && current !== 'ANALYZE') return [];
    const off =
      entry.kind === 'ANALYZE' && support?.analyze === 'unsupported'
        ? EXPLAIN_MENU_TEXT.analyzeUnsupported
        : undefined;
    return [
      {
        id: `kind-${entry.kind.toLowerCase()}`,
        label: entry.label,
        hint: entry.description,
        kind: 'choice',
        checked: current === entry.kind,
        ...(off === undefined ? {} : { disabledReason: off }),
        next: entry.request
      }
    ];
  });
  return [{ id: 'kind', title: 'Explain', items }];
}

/** The menu of an engine for the connection's choice and what its server takes. */
export function explainMenuOf(
  engine: ExplainMenuEngine,
  choice: SqlExplainRequest,
  support: SqlExplainSupport | null
): ExplainMenuSection[] {
  return engine === 'postgresql'
    ? postgresqlMenu(choice, support)
    : clickhouseMenu(choice, support);
}
