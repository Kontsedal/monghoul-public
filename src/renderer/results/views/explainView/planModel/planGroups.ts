/**
 * Repeated sibling steps as one row, pure: a view-model step over the
 * plan's trees. The engines' models stay as they are.
 *
 * Siblings under one parent fold into a group row when they are the same step, on relations of one
 * family (PostgreSQL partitions under Append, `analytics.events_p01` to `_p16`), with the same
 * subtree shape, and there are `GROUP_MIN` or more of them. A member the caller keeps out (one
 * with a finding, a warm or hot one, the selected one) stays a row of its own before the group.
 * The group is a made node: its children are its members, so the table opens it as a tree row,
 * and its numbers are the sums of its members'.
 */
import type { PlanMetrics, PlanNode } from '@shared/providers/plan/planModel';

/** The members a group needs: fewer siblings read as fast as one row. */
export const GROUP_MIN = 4;

/** The id prefix of a made group node. */
const GROUP = 'group:';

export const isGroupId = (id: string | null | undefined): boolean => id?.startsWith(GROUP) === true;

/** One group: the made node, its members and the words of its family. */
export interface PlanGroup {
  node: PlanNode;
  members: PlanNode[];
  parentId: string;
}

/**
 * The family of a relation: its name less a trailing partition number, `analytics.events_p01` to
 * `analytics.events`, `sales_2024_01` to `sales`. A name with no number is its own family.
 */
export function familyOf(relation: string): string {
  return relation.replace(/(_p?\d+)+$/i, '');
}

/** A subtree's shape: the kinds of its steps, nested. */
const shapeOf = (node: PlanNode): string => `${node.kind}(${node.children.map(shapeOf).join(',')})`;

/** The numbers a group adds up from its members. */
const SUMMED: ReadonlyArray<keyof PlanMetrics> = [
  'totalMs',
  'selfMs',
  'share',
  'costTotal',
  'costSelf',
  'costShare',
  'rowsActual',
  'rowsEstimated',
  'rowsRead',
  'keysRead',
  'loops'
];

function summedMetrics(members: readonly PlanNode[]): PlanMetrics {
  const out: Record<string, number> = {};
  for (const field of SUMMED) {
    const values = members.flatMap((member) => {
      const value = member.metrics[field];
      return typeof value === 'number' ? [value] : [];
    });
    if (values.length > 0) out[field] = values.reduce((sum, value) => sum + value, 0);
  }
  return out as PlanMetrics;
}

/** A step and every step under it. */
const subtreeOf = (node: PlanNode): PlanNode[] => [node, ...node.children.flatMap(subtreeOf)];

/**
 * The made node of a group: the members' kind, the family's words, the summed numbers. `nth` tells
 * apart two groups of one kind and family whose members have other shapes.
 */
function groupNode(
  parentId: string,
  members: readonly PlanNode[],
  family: string,
  nth: number
): PlanNode {
  const [first] = members;
  const kind = first?.kind ?? '';
  const partitions = members.some((member) => member.relation !== family);
  return {
    id: `${GROUP}${parentId}:${kind}:${family}${nth > 1 ? `:${nth}` : ''}`,
    kind,
    relation: `${members.length} ${partitions ? 'partitions' : 'reads'} of ${family}`,
    ...(first?.description ? { description: first.description } : {}),
    children: [...members],
    metrics: summedMetrics(members),
    conditions: [],
    extras: [],
    approximate: members.some((member) => member.approximate)
  };
}

/**
 * The plan's trees with each run of repeated siblings folded into a group node, and the groups by
 * their ids. `keep` names a member that stays a row of its own.
 */
export function groupedRoots(
  roots: readonly PlanNode[],
  keep: (node: PlanNode) => boolean
): { roots: PlanNode[]; groups: Map<string, PlanGroup> } {
  const groups = new Map<string, PlanGroup>();
  const visit = (node: PlanNode): PlanNode => {
    const children = node.children.map(visit);
    const buckets = new Map<string, PlanNode[]>();
    for (const child of children) {
      if (child.relation === undefined) continue;
      const key = `${child.kind}|${familyOf(child.relation)}|${shapeOf(child)}`;
      buckets.set(key, [...(buckets.get(key) ?? []), child]);
    }
    const folded = new Map<string, PlanNode>();
    const inGroup = new Set<string>();
    const made = new Map<string, number>();
    for (const bucket of buckets.values()) {
      // A finding, heat or the selection anywhere in a member keeps it out.
      const members = bucket.filter((child) => !subtreeOf(child).some(keep));
      const relation = members[0]?.relation;
      if (members.length < GROUP_MIN || relation === undefined) continue;
      const family = familyOf(relation);
      const nth = (made.get(`${members[0]?.kind}|${family}`) ?? 0) + 1;
      made.set(`${members[0]?.kind}|${family}`, nth);
      const group = groupNode(node.id, members, family, nth);
      groups.set(group.id, { node: group, members, parentId: node.id });
      folded.set(members[0]?.id ?? '', group);
      for (const member of members) inGroup.add(member.id);
    }
    // An unchanged subtree keeps its objects, so a caller that keys on the trees sees no new plan.
    const same = children.every((child, i) => child === node.children[i]);
    if (folded.size === 0) return same ? node : { ...node, children };
    const next = children.flatMap((child) => {
      const group = folded.get(child.id);
      if (group) return [group];
      return inGroup.has(child.id) ? [] : [child];
    });
    return { ...node, children: next };
  };
  const next = roots.map(visit);
  return { roots: next.every((root, i) => root === roots[i]) ? [...roots] : next, groups };
}

/**
 * The trees the table draws: grouped, but not while a compare is on. The compare
 * maps the plan's own steps, so a made group has no Previous numbers, and a changed member could
 * hide behind a group that looks the same.
 */
export function groupingOf(
  roots: readonly PlanNode[],
  keep: (node: PlanNode) => boolean,
  compared: boolean
): { roots: PlanNode[]; groups: Map<string, PlanGroup> } {
  return compared ? { roots: [...roots], groups: new Map() } : groupedRoots(roots, keep);
}
