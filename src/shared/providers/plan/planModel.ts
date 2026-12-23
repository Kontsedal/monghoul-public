/**
 * One plan model for every engine's adapter; `planMath.ts` derives the numbers. Every metric is
 * optional.
 */
import type { PlanFinding } from './planFindings';

/**
 * `estimate`: nothing ran. `analyze`: the statement ran to measure. `profile`: a real run's log.
 */
export type PlanMode = 'estimate' | 'analyze' | 'profile';

export type PlanEngine = 'postgresql' | 'clickhouse' | 'sqlite' | 'mongodb';

export interface PlanNode {
  /** The node's path from the root, `0.1.0`: stable for one plan, for a selection or a compare. */
  id: string;
  /** The engine's name of the node: `Seq Scan`, `ReadFromMergeTree`, `SEARCH`. */
  kind: string;
  /** What the node does, in plain words, when the adapter knows it. */
  description?: string;
  /** The relation the node reads, `schema.name`; never an alias alone. */
  relation?: string;
  alias?: string;
  index?: string;
  /** How a read finds its rows, in the engine's words. */
  access?: string;
  /** A join's type: `Inner`, `Left`, `Anti`. */
  joinType?: string;
  /** Granules each ClickHouse index kept, in order; the access line names the pruning index. */
  pruning?: { index: string; from: number; to: number }[];
  children: PlanNode[];
  metrics: PlanMetrics;
  conditions: PlanCondition[];
  /** The engine's other facts, for the node's detail panel. */
  extras: PlanExtra[];
  /**
   * Self time and own buffers are approximate, as with parallel workers; the panel says "about".
   */
  approximate: boolean;
  /** Where this node's time is counted when not in its parent, as a CTE in its CTE Scan. */
  timeOwner?: string;
  /** The InitPlan a CTE Scan reads, so same-named CTEs in two subqueries stay apart. */
  cteProducer?: string;
}

/** Buffers in blocks (PostgreSQL BUFFERS), with I/O times in ms where measured. */
export interface PlanBuffers {
  hit?: number;
  read?: number;
  dirtied?: number;
  written?: number;
  tempRead?: number;
  tempWritten?: number;
  ioReadMs?: number;
  ioWriteMs?: number;
}

/** How far the planner's estimate was from the actual rows, per loop. */
export interface PlanMisestimate {
  /** The larger of actual and estimate over the smaller, each at least 1: 1 is exact. */
  factor: number;
  /** `under`: more rows came than the planner expected. `over`: fewer came. */
  direction: 'under' | 'over' | 'exact';
}

/** A node's numbers. Each is optional: an engine fills what it gives. */
export interface PlanMetrics {
  /** The node's time in ms with the nodes under it, over all its loops. */
  totalMs?: number;
  /** Computed: `totalMs` less the children's, never below 0. */
  selfMs?: number;
  /** Computed: the node's share of the plan's self time, 0 to 1. */
  share?: number;
  /** The planner's total cost of the node with the nodes under it (PostgreSQL). */
  costTotal?: number;
  /** Computed: `costTotal` less the children's, never below 0. */
  costSelf?: number;
  /** Computed when the plan has no time: the self cost over the root's cost, 0 to 1. */
  costShare?: number;
  /** The planner's rows over all loops. */
  rowsEstimated?: number;
  /** The actual rows over all loops. */
  rowsActual?: number;
  /** Computed: the estimate's factor per loop, with its direction. */
  misestimate?: PlanMisestimate;
  loops?: number;
  /** The rows a filter, a recheck or a join filter removed, over all loops. */
  rowsRemoved?: number;
  /** The rows the node read: ClickHouse's rows to read, PostgreSQL's scan rows and removed rows. */
  rowsRead?: number;
  /** The index keys the node read: MongoDB's `keysExamined`. */
  keysRead?: number;
  bytesRead?: number;
  /** Computed: own buffers, never below 0. */
  buffers?: PlanBuffers;
  /** The node's buffers with the nodes under it, as PostgreSQL gives them. */
  buffersTotal?: PlanBuffers;
  /** Computed: the node's own time in ms in reads and writes of blocks. */
  ioMs?: number;
  /** The memory in kB a sort or a hash used. */
  memoryKb?: number;
  /** The disk in kB a sort or a hash wrote: a spill. */
  diskKb?: number;
  workers?: { planned: number; launched?: number };
  granules?: { selected: number; total: number };
  parts?: { selected: number; total: number };
}

/** A node's condition, as the engine writes it. */
export interface PlanCondition {
  role: 'filter' | 'index' | 'join' | 'sort' | 'group' | 'other';
  label: string;
  text: string;
}

/** One of the engine's facts about a node or a plan. */
export interface PlanExtra {
  group: string;
  label: string;
  value: string | number;
  unit?: string;
}

/** What the whole plan says. */
export interface PlanSummary {
  engine: PlanEngine;
  mode: PlanMode;
  /** What the server was asked: `['ANALYZE', 'BUFFERS']`. */
  options: string[];
  /** The app's Explain sent it, so a PostgreSQL read ran read-only. Absent for a typed EXPLAIN. */
  requested?: true;
  executionMs?: number;
  planningMs?: number;
  jitMs?: number;
  rowsReturned?: number;
  rowsEstimated?: number;
  /** ClickHouse's rows to read (`EXPLAIN ESTIMATE`). */
  rowsToRead?: number;
  /** The rows the run read: MongoDB's documents examined. */
  rowsRead?: number;
  /** The index keys the run read: MongoDB's keys examined. */
  keysRead?: number;
  /** A PostgreSQL data change's rows to change: the estimate under `ModifyTable`. */
  rowsToChange?: number;
  cost?: number;
  /** The plan's own facts: triggers, settings, planning buffers. */
  extras: PlanExtra[];
}

/** A rejected plan, with its trial numbers when every candidate ran. */
export interface PlanCandidate {
  root: PlanNode;
  /** The trial's totals: the planner ran each candidate for a short time to pick one. */
  trial?: {
    executionMs?: number;
    rowsReturned?: number;
    rowsRead?: number;
    keysRead?: number;
    /** MongoDB's score of the candidate: the planner picks the highest. */
    score?: number;
  };
  /** The shard that planned it, for a sharded MongoDB plan: each shard plans by itself. */
  shard?: string;
}

/** An adapter's plan: the summary and the root, with the derived numbers computed. */
export interface PlanModel {
  summary: PlanSummary;
  root: PlanNode;
  /** The plan's findings, the largest weight first; absent until the engine's rules give them. */
  findings?: PlanFinding[];
  /** The candidate plans the planner did not pick; absent for an engine that gives none. */
  rejected?: PlanCandidate[];
}

/** The id of a child: its parent's id and its place. */
export const childId = (parentId: string, index: number): string => `${parentId}.${index}`;

export const ROOT_ID = '0';

/** A MongoDB aggregate root, whose stages draw at the top like SQLite's `QUERY PLAN`. */
export const MONGODB_PIPELINE = 'Pipeline';
