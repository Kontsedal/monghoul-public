/**
 * The deepest level a plan model holds, for every engine. A plan
 * can be 10,000 levels deep, and the model, its derived numbers, the findings and the table walk
 * the tree by recursion. So each adapter cuts the server's plan at `PLAN_DEPTH_MAX` before it
 * builds the model, and one "More steps" node says how many steps it does not draw. Pure.
 */
import type { PlanNode } from './planModel';

/** The deepest level the model holds; the root is level 0. */
export const PLAN_DEPTH_MAX = 200;

/** The kind of the node that stands for the steps under the deepest level. */
export const MORE_STEPS = 'More steps';

/** The words of the "More steps" node: how many steps it does not draw. */
export const moreStepsText = (hidden: number): string =>
  `${hidden.toLocaleString('en-US')} deeper ${hidden === 1 ? 'step is' : 'steps are'} not drawn. The result's cell holds the whole plan.`;

/** A model node of kind "More steps", with its words. */
export function moreStepsNode(id: string, hidden: number): PlanNode {
  return {
    id,
    kind: MORE_STEPS,
    description: moreStepsText(hidden),
    children: [],
    metrics: {},
    conditions: [],
    extras: [],
    approximate: false
  };
}

interface Tree<T> {
  children: T[];
}

/** The count of the nodes under a node, with a stack. */
function countUnder<T extends Tree<T>>(node: T): number {
  let count = 0;
  const stack = [...node.children];
  while (stack.length > 0) {
    const next = stack.pop() as T;
    count++;
    for (const child of next.children) stack.push(child);
  }
  return count;
}

/** The deepest level of a tree, with a stack. */
function depthOf<T extends Tree<T>>(root: T): number {
  let deepest = 0;
  const stack: Array<[T, number]> = [[root, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [T, number];
    if (depth > deepest) deepest = depth;
    for (const child of node.children) stack.push([child, depth + 1]);
  }
  return deepest;
}

/**
 * A server's plan cut at `PLAN_DEPTH_MAX`: a node at that level with children gets one `more`
 * node in their place, and `hidden` gives that node's count of steps. A plan that is not that
 * deep comes back as it is.
 */
export function capPlanDepth<T extends Tree<T>>(
  root: T,
  more: () => T
): { root: T; hidden: (node: T) => number | undefined } {
  const counts = new WeakMap<object, number>();
  const hidden = (node: T) => counts.get(node);
  if (depthOf(root) <= PLAN_DEPTH_MAX) return { root, hidden };
  const copy: T = { ...root, children: [] };
  const stack: Array<[T, T, number]> = [[root, copy, 0]];
  while (stack.length > 0) {
    const [source, target, depth] = stack.pop() as [T, T, number];
    if (depth >= PLAN_DEPTH_MAX && source.children.length > 0) {
      const marker = more();
      counts.set(marker, countUnder(source));
      target.children = [marker];
      continue;
    }
    target.children = source.children.map((child) => {
      const next: T = { ...child, children: [] };
      stack.push([child, next, depth + 1]);
      return next;
    });
  }
  return { root: copy, hidden };
}
