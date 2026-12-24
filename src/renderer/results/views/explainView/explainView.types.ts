import type { PlanFinding, PlanIndexProposal } from '@shared/providers/plan/planFindings';
import type {
  PlanCandidate,
  PlanExtra,
  PlanModel,
  PlanNode,
  PlanSummary
} from '@shared/providers/plan/planModel';
import type { StepColors } from './planModel/planColor';
import type { PlanCompare } from './planModel/planCompare';
import type { PlanReadoutItem } from './planModel/planFormat';
import type { PlanGroup } from './planModel/planGroups';
import type { PlanColumns, PlanRow } from './planModel/planTable';
import type { TimeLayout } from './planModel/planTime';

export type ExplainViewProps = {
  data: Record<string, unknown>;
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
  // Optional — when present, enables the Compare-candidates profiling re-run in place.
  tabId?: string;
  code?: string;
  /** A SQL plan's raw answer and statement, for the plan's copies. */
  planSource?: PlanSource;
  /** The tab's plans of its Explain runs, for the plan header's menu. */
  planHistory?: PlanHistoryView;
};

/**
 * What the Explain view draws: the plan section of the document's plan model, or `null` for a
 * document that is no plan of any engine.
 */
export type ExplainViewController = {
  plan: PlanViewController | null;
};

/**
 * MongoDB's Compare candidates: it runs the query again with `allPlansExecution`, so
 * each rejected plan gets the numbers of its trial.
 */
export interface PlanCandidatesControl {
  /** The button shows: a profile can run and none ran for this plan. */
  canProfile: boolean;
  profiled: boolean;
  profiling: boolean;
  profile: () => void;
}

/** What the result gives the plan view besides the plan: the server's answer and the statement. */
export interface PlanSource {
  /** The server's answer as it came: PostgreSQL's JSON, ClickHouse's JSON, SQLite's rows. */
  raw: string;
  /** The statement the plan is of, when the window knows it. */
  statement?: string;
  /**
   * With no statement: the draft's text of the revision the run read. It holds the statement and
   * maybe others, so it only tells which table a plan's name means.
   */
  names?: string;
}

export type PlanCopy = 'text' | 'markdown' | 'raw';

/** One plan of the tab's history, as the plan header's menu lists it. */
export interface PlanHistoryItem {
  id: string;
  /** Its place in the history, 1 for the oldest. */
  position: number;
  /** The time of day of its run: `14:02`. */
  time: string;
  /** Its total: `10.4 ms`, `cost 1,204`, `24,576 rows to read`; absent when it has none. */
  measure?: string;
  /** Its mode in words: `Analyze`, `Estimate`. */
  mode: string;
  /** The menu's words of the plan: `Plan 3 of 5 · 14:02 · 10.4 ms`. */
  label: string;
}

/** The plan a compare reads as the one before. */
export interface PlanBaseline {
  id: string;
  model: PlanModel;
  /** The statement of the plan, when the window knew it. */
  statement?: string;
  /** Its words: `plan 1 of 3, 14:02`. */
  words: string;
}

/** The tab's plans of its Explain runs, the last five, kept in memory. */
export interface PlanHistoryView {
  /** The plans, the oldest first. */
  items: PlanHistoryItem[];
  shownId: string;
  latestId: string;
  /** The plan a compare reads, or null when no compare is on. */
  baseline: PlanBaseline | null;
  /** Show a plan of the history; the latest's id goes back to the latest. */
  show: (id: string) => void;
  /** Compare the shown plan with a plan of the history, or stop with null. */
  compareWith: (id: string | null) => void;
}

/** The two drawings of a plan. */
export type PlanShape = 'table' | 'time';

/** The plan view's plain values and commands, as its bridge gives them to the view. */
export interface PlanViewController {
  summary: PlanSummary;
  extras: PlanExtra[];
  /** The table's top-level nodes, for a lookup of any node by its id. */
  roots: PlanNode[];
  columns: PlanColumns;
  rows: PlanRow[];
  findings: PlanFinding[];
  readout: PlanReadoutItem[];
  selectedId: string | null;
  selectedNode: PlanNode | undefined;
  /** A note the readout carries in the secondary colour: the merge sentence of a sharded aggregate. */
  readoutNote: string | undefined;
  panelOpen: boolean;
  findingsOpen: boolean;
  filter: string;
  hasRaw: boolean;
  /** The tab's plans, for the header's menu; null in a view with no history. */
  history: PlanHistoryView | null;
  /** The candidate plans the planner did not pick: MongoDB's rejected plans. */
  rejected: PlanCandidate[];
  /** MongoDB's Compare candidates; null for an engine with no candidates. */
  candidates: PlanCandidatesControl | null;
  /**
   * Open the Create index window with a finding's index (MongoDB); null where the window cannot
   * create one, so a statement stays a copy.
   */
  createIndex: ((proposal: PlanIndexProposal) => void) | null;
  /** The shown plan beside the baseline, while a compare is on. */
  compare: PlanCompare | null;
  /** The group rows of repeated sibling steps, by their ids. */
  groups: ReadonlyMap<string, PlanGroup>;
  /** The steps under a Limit that stopped early. */
  stoppedEarly: ReadonlySet<string>;
  /** The colour roles of each step, by its id. */
  colors: ReadonlyMap<string, StepColors>;
  /** The drawing shown: the table, or the Time view. */
  shape: PlanShape;
  /** The plan has a Time view: it has time or cost, and no compare is on. */
  timeAvailable: boolean;
  /** The Time view's layout while it shows. */
  time: TimeLayout | undefined;
  zoomId: string | null;
  setShape: (shape: PlanShape) => void;
  zoomTo: (id: string | null) => void;
  select: (id: string, panel?: boolean) => void;
  toggle: (id: string) => void;
  move: (delta: 1 | -1) => void;
  first: () => void;
  last: () => void;
  right: () => void;
  left: () => void;
  openPanel: () => void;
  closePanel: () => void;
  setFilter: (filter: string) => void;
  toggleFindings: () => void;
  showFinding: (finding: PlanFinding) => void;
  copy: (kind: PlanCopy) => void;
  copySql: (sql: string) => void;
}
