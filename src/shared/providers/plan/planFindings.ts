/**
 * A plan's actionable findings, largest `weight` first. A finding states a measurement; the app
 * runs none of its actions.
 */

/** An index a MongoDB finding offers to create: the window's Create index opens with it. */
export interface PlanIndexProposal {
  collection: string;
  keys: Record<string, number>;
  /** The collation the command carries: the index gets it, and Create index opens with it. */
  collation?: Record<string, unknown>;
  /** The index's name, when the server's own name would clash: an index with a collation. */
  name?: string;
  /**
   * The effective collation, or undefined for simple; `known` false means no index can hide the
   * offer.
   */
  effectiveCollation?: { value?: Record<string, unknown>; known: boolean };
}

/** What a finding offers: text the person copies. */
export interface PlanFindingAction {
  /** `ddl` creates or changes an object, `maintenance` is a statement such as VACUUM. */
  kind: 'ddl' | 'setting' | 'maintenance' | 'rewrite';
  /** A short verb on a button when there is a statement, else a line of advice. */
  label: string;
  /** Why the statement helps, one sentence, said as text above it. */
  why?: string;
  /** The statement to copy, when the rule can write one: SQL, or MongoDB's `createIndex` call. */
  sql?: string;
  /** The keys MongoDB's Create index opens with; SQL actions stay a copy. */
  createIndex?: PlanIndexProposal;
  /** When the statement holds only for some column types, as with a cast. */
  note?: string;
}

export interface PlanFinding {
  /** The rule's stable name: `pg.filtered-scan`. */
  ruleId: string;
  /** `warning` is a cost to look at, `info` a fact, `success` a good sign. */
  type: 'warning' | 'info' | 'success';
  /** The id of the node the finding is about (`PlanNode.id`), when it is about one node. */
  nodeId?: string;
  /** One line: `Seq Scan on sales.orders read 240,000 rows to keep 1,200`. */
  title: string;
  /** The full text, with the numbers the rule read. */
  text: string;
  /** 0 to 1: the named node's share of time, else of cost; 0 without one. */
  weight: number;
  actions: PlanFindingAction[];
}

/** `240,000`; past 2^53 the digits are lost, so `about 9.0e15`. */
export function countText(n: number): string {
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER) {
    return `about ${n.toExponential(1).replace('e+', 'e')}`;
  }
  return Math.round(n).toLocaleString('en-US');
}

/** A share as a finding writes it: `92%`; a share above 0 and under 1% is `under 1%`. */
export function percentText(share: number): string {
  if (share > 0 && share < 0.01) return 'under 1%';
  return `${Math.round(share * 100)}%`;
}

/** `Copy index` for SQL and MongoDB alike; the tooltip says what it copies. */
function copyLabelOf(sql: string): string {
  const text = sql.trim();
  if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(text)) return 'Copy index';
  if (/^ANALYZE\b/i.test(text)) return 'Copy ANALYZE statement';
  if (/^VACUUM\b/i.test(text)) return 'Copy VACUUM statement';
  if (/^ALTER\s+TABLE\b/i.test(text)) return 'Copy ALTER TABLE statement';
  if (/^SET\b/i.test(text)) return 'Copy SET statement';
  if (/^db\./.test(text)) return 'Copy command';
  return 'Copy statement';
}

/** Each statement action becomes a short button; an explaining label moves to `why`. */
export function withActionLabels(findings: readonly PlanFinding[]): PlanFinding[] {
  return findings.map((finding) => {
    if (!finding.actions.some((action) => action.sql && !action.label.startsWith('Copy '))) {
      return finding;
    }
    return {
      ...finding,
      actions: finding.actions.map((action) =>
        action.sql && !action.label.startsWith('Copy ')
          ? { ...action, why: action.label, label: copyLabelOf(action.sql) }
          : action
      )
    };
  });
}

export function sortFindings(
  findings: readonly PlanFinding[],
  nodeOrder: readonly string[]
): PlanFinding[] {
  const place = new Map(nodeOrder.map((id, i) => [id, i]));
  const placeOf = (finding: PlanFinding) =>
    finding.nodeId === undefined
      ? nodeOrder.length
      : (place.get(finding.nodeId) ?? nodeOrder.length);
  return findings
    .map((finding, i) => ({ finding, i }))
    .sort(
      (a, b) =>
        b.finding.weight - a.finding.weight || placeOf(a.finding) - placeOf(b.finding) || a.i - b.i
    )
    .map(({ finding }) => finding);
}

/** The one `success` finding, only when no finding is a warning. */
export function withSuccess(
  findings: readonly PlanFinding[],
  success: PlanFinding | undefined
): PlanFinding[] {
  const warned = findings.some((finding) => finding.type === 'warning');
  return success === undefined || warned ? [...findings] : [...findings, success];
}
