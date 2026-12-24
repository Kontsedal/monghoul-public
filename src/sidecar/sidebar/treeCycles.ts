/**
 * Reject a move that would make a node its own ancestor. A cycle (A→B→A) leaves both nodes
 * unreachable from the root, so the branch vanishes and the drag layer's ancestor walk spins
 * forever; client-side checks alone would leave MCP and other windows free to write one. It walks
 * up from the proposed parent (short, and section-agnostic), with a visited set so already-cyclic
 * data cannot hang it.
 */
export function assertMoveIsAcyclic(
  nodes: Array<{ id: string; parentId: string | null }>,
  id: string,
  parentId: string | null
): void {
  if (parentId === null) return;
  if (parentId === id) throw new Error('A folder cannot be moved inside itself');

  const parentOf = new Map(nodes.map((node) => [node.id, node.parentId]));
  const seen = new Set<string>();
  let cursor: string | null | undefined = parentId;
  while (cursor) {
    if (cursor === id) throw new Error('A folder cannot be moved inside one of its own children');
    if (seen.has(cursor)) return;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
}
