/** AST walking over acorn-loose ESTree nodes, for MongoDB context detection. */

import type {
  ArrayExpression,
  CallExpression,
  Expression,
  Identifier,
  Literal,
  MemberExpression,
  Node,
  ObjectExpression,
  Program,
  Property,
  SpreadElement
} from 'estree';

export type AcornNode = Node & { start: number; end: number };

/** A node read by its keys: a key holds a child node, a list of them or a plain value. */
export type NodeFields = Partial<Record<string, { type?: unknown } | { type?: unknown }[]>>;

export function buildParentMap(ast: Program): Map<Node, Node> {
  const map = new Map<Node, Node>();
  const visit = (node: Node, parent: Node | null) => {
    if (parent) map.set(node, parent);
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range')
        continue;
      const val = (node as Node & NodeFields)[key];
      if (val && typeof val === 'object') {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item.type === 'string') visit(item as Node, node);
          }
        } else if (typeof val.type === 'string') {
          visit(val as Node, node);
        }
      }
    }
  };
  visit(ast, null);
  return map;
}

/** The deepest node containing the offset, or null. */
export function findNodeAtOffset(ast: Program, offset: number): Node | null {
  let best: Node | null = null;
  let bestSize = Infinity;

  const visit = (node: Node) => {
    const n = node as AcornNode;
    if (n.start == null || n.end == null) return;
    if (offset < n.start || offset > n.end) return;

    const size = n.end - n.start;
    // Use <= so that deeper nodes (visited later) win over shallower ones
    // when they span the same range
    if (size <= bestSize) {
      best = node;
      bestSize = size;
    }

    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range')
        continue;
      const val = (node as Node & NodeFields)[key];
      if (val && typeof val === 'object') {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item.type === 'string') visit(item as Node);
          }
        } else if (typeof val.type === 'string') {
          visit(val as Node);
        }
      }
    }
  };

  visit(ast);
  return best;
}

export function* walkAncestors(node: Node, parentMap: Map<Node, Node>): Generator<Node> {
  let current = parentMap.get(node);
  while (current) {
    yield current;
    current = parentMap.get(current);
  }
}

const LIBRARY_NAMESPACES = new Set(['_', 'dayjs', 'luxon', 'faker']);

/** The root identifier of a callee chain: `db.collection("x").find({})` gives `db`. */
export function resolveCalleeRoot(node: Expression | Node): string | null {
  if (node.type === 'Identifier') return (node as Identifier).name;
  if (node.type === 'MemberExpression') {
    return resolveCalleeRoot((node as MemberExpression).object as Expression);
  }
  if (node.type === 'CallExpression') {
    return resolveCalleeRoot((node as CallExpression).callee as Expression);
  }
  return null;
}

/** Inside a call chain rooted at `_`, `dayjs`, `luxon` or `faker`. */
export function isInLibraryCallChain(node: Node, parentMap: Map<Node, Node>): boolean {
  const chain = [node, ...walkAncestors(node, parentMap)];
  for (const n of chain) {
    if (n.type === 'CallExpression') {
      const root = resolveCalleeRoot((n as CallExpression).callee as Expression);
      if (root && LIBRARY_NAMESPACES.has(root)) return true;
    }
    if (n.type === 'MemberExpression') {
      const root = resolveCalleeRoot(n as MemberExpression);
      if (root && LIBRARY_NAMESPACES.has(root)) return true;
    }
  }
  return false;
}

/** Which argument index (0-based) `cursorOffset` falls in. */
export function getArgumentIndex(call: CallExpression, cursorOffset: number): number {
  const args = call.arguments;
  if (args.length === 0) return 0;

  for (let i = args.length - 1; i >= 0; i--) {
    const arg = args[i] as AcornNode;
    if (arg.start != null && cursorOffset >= arg.start) return i;
  }
  return 0;
}

const QUERY_METHODS = new Set([
  'find',
  'findOne',
  'countDocuments',
  'deleteOne',
  'deleteMany',
  'distinct',
  'findOneAndDelete'
]);
const UPDATE_METHODS = new Set([
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  // The legacy spelling, still valid and still written. `operatorContexts.ts` has always listed it
  // among the methods that accept a PIPELINE; this set is what decides whether the method is
  // recognised at all, and without it `db.c.update({}, [ { | } ])` fell to the 255-entry catch-all.
  'update'
]);
const INSERT_METHODS = new Set(['insertOne', 'insertMany']);
// `watch` takes a change-stream pipeline as its first argument, exactly like `aggregate`.
const AGGREGATION_METHODS = new Set(['aggregate', 'watch']);
/**
 * Calls taking an options document, routed by the key under the cursor rather than every operator.
 */
const OPTIONS_METHODS = new Set([
  'findAndModify',
  'bulkWrite',
  'createCollection',
  'createView',
  // Its second argument is an options document, and one of its keys — `partialFilterExpression` —
  // takes a query predicate. Unclassified, the whole call opened all 255.
  'createIndex',
  'createIndexes'
]);

/** `db.collection("x").find(...)` gives `find`. */
export function getMethodName(call: CallExpression): string | null {
  const callee = call.callee;
  if (callee.type === 'MemberExpression') {
    const prop = (callee as MemberExpression).property;
    if (prop.type === 'Identifier') return (prop as Identifier).name;
  }
  return null;
}

export function classifyMethod(
  methodName: string
): 'query' | 'update' | 'insert' | 'aggregation' | 'fieldName' | 'options' | null {
  if (QUERY_METHODS.has(methodName)) return methodName === 'distinct' ? 'fieldName' : 'query';
  if (UPDATE_METHODS.has(methodName)) return 'update';
  if (INSERT_METHODS.has(methodName)) return 'insert';
  if (AGGREGATION_METHODS.has(methodName)) return 'aggregation';
  if (OPTIONS_METHODS.has(methodName)) return 'options';
  return null;
}

/** From `.collection("name")`, `.getCollection("name")` or the `db.name` shorthand. */
export function extractCollectionFromChain(node: Expression | Node): string | null {
  if (node.type === 'CallExpression') {
    const call = node as CallExpression;
    const callee = call.callee;
    if (callee.type === 'MemberExpression') {
      const prop = (callee as MemberExpression).property;
      if (
        prop.type === 'Identifier' &&
        ((prop as Identifier).name === 'collection' ||
          (prop as Identifier).name === 'getCollection')
      ) {
        const arg = call.arguments[0];
        if (arg?.type === 'Literal' && typeof (arg as Literal).value === 'string') {
          return (arg as Literal).value as string;
        }
      }
      // Recurse into the object (the part before the method)
      return extractCollectionFromChain((callee as MemberExpression).object);
    }
  }
  if (node.type === 'MemberExpression') {
    // The `db.orders` shorthand, read off `db.<name>` only. Names `db` itself has
    // (`DB_MEMBERS_THAT_ARE_NOT_COLLECTIONS`) are not collections.
    const member = node as MemberExpression;
    const object = member.object;
    const property = member.property;
    if (
      object.type === 'Identifier' &&
      (object as Identifier).name === 'db' &&
      property.type === 'Identifier' &&
      !member.computed &&
      !DB_MEMBERS_THAT_ARE_NOT_COLLECTIONS.has((property as Identifier).name)
    ) {
      return (property as Identifier).name;
    }
    return extractCollectionFromChain(member.object);
  }
  return null;
}

/** Shared with `extractReferencedCollections`, so resolution and schema analysis agree. */
export const DB_MEMBERS_THAT_ARE_NOT_COLLECTIONS: ReadonlySet<string> = new Set([
  'stats',
  'admin',
  'command'
]);

/** A database-level call: on `db` or `db.getSiblingDB(…)`, not on a collection. */
export function isDatabaseLevelCall(callee: Expression | Node): boolean {
  if (callee.type !== 'MemberExpression') return false;
  const object = (callee as MemberExpression).object;
  if (object.type === 'Identifier') return (object as Identifier).name === 'db';
  if (object.type === 'CallExpression') {
    const inner = (object as CallExpression).callee;
    if (inner.type !== 'MemberExpression') return false;
    const prop = (inner as MemberExpression).property;
    return prop.type === 'Identifier' && (prop as Identifier).name === 'getSiblingDB';
  }
  return false;
}

/** Quoted or unquoted. */
export function getPropertyKeyName(prop: Property | SpreadElement): string | null {
  if (prop.type === 'SpreadElement') return null;
  const key = prop.key;
  if (key.type === 'Identifier') return (key as Identifier).name;
  if (key.type === 'Literal' && typeof (key as Literal).value === 'string') {
    return (key as Literal).value as string;
  }
  return null;
}

export function getObjectKeys(obj: ObjectExpression): string[] {
  return obj.properties.map((p) => getPropertyKeyName(p)).filter((k): k is string => k != null);
}

/** Top-level entries; `valueLiteral` is the raw text, for `$project` 0 and 1. */
export function getObjectKeyValues(
  obj: ObjectExpression,
  sourceText: string
): { key: string; valueLiteral: string }[] {
  return obj.properties
    .map((p) => {
      if (p.type === 'SpreadElement') return null;
      const key = getPropertyKeyName(p);
      if (!key) return null;
      const val = p.value as AcornNode;
      const valueLiteral =
        val.start != null && val.end != null ? sourceText.slice(val.start, val.end).trim() : '';
      return { key, valueLiteral };
    })
    .filter((e): e is { key: string; valueLiteral: string } => e != null);
}

export function findProperty(obj: ObjectExpression, key: string): Property | undefined {
  return obj.properties.find(
    (p): p is Property => p.type === 'Property' && getPropertyKeyName(p) === key
  );
}

export function getStringPropertyValue(obj: ObjectExpression, key: string): string | undefined {
  const prop = findProperty(obj, key);
  if (!prop) return undefined;
  if (prop.value.type === 'Literal' && typeof (prop.value as Literal).value === 'string') {
    return (prop.value as Literal).value as string;
  }
  return undefined;
}

export function getArrayStringValues(node: ArrayExpression): string[] {
  return node.elements
    .filter(
      (el): el is Literal => el?.type === 'Literal' && typeof (el as Literal).value === 'string'
    )
    .map((el) => el.value as string);
}

/** The operators whose value is a value OF the field they sit under. `enumFieldAt` reads it too. */
export const ENUM_PROPAGATING_OPERATORS: ReadonlySet<string> = new Set([
  '$in',
  '$nin',
  '$all',
  '$eq',
  '$ne'
]);

/** The field above an enum-propagating operator: `status: { $in: ["pen|` gives `status`. */
export function detectOperatorValueField(node: Node, parentMap: Map<Node, Node>): string | null {
  for (const ancestor of walkAncestors(node, parentMap)) {
    if (ancestor.type !== 'Property') continue;
    const prop = ancestor as Property;
    const keyName = getPropertyKeyName(prop);
    if (!keyName) continue;

    if (ENUM_PROPAGATING_OPERATORS.has(keyName)) {
      // The parent should be an ObjectExpression (the operator object)
      const operatorObj = parentMap.get(prop);
      if (operatorObj?.type !== 'ObjectExpression') continue;

      // The operator object should be a property value, and the property key is the field name
      const fieldProp = parentMap.get(operatorObj);
      if (fieldProp?.type !== 'Property') continue;
      const fieldName = getPropertyKeyName(fieldProp as Property);
      if (fieldName && !fieldName.startsWith('$')) return fieldName;
    }

    // Also check: cursor is directly inside an array under an operator
    // e.g. $in: ["|"] — the array is the operator value
    if (ancestor.type === 'Property') {
      const arrOrVal = prop.value;
      if (arrOrVal.type === 'ArrayExpression') {
        const arrParentProp = parentMap.get(arrOrVal);
        if (arrParentProp?.type === 'Property') {
          const opName = getPropertyKeyName(arrParentProp as Property);
          if (opName && ENUM_PROPAGATING_OPERATORS.has(opName)) {
            const opObj = parentMap.get(arrParentProp);
            if (opObj?.type === 'ObjectExpression') {
              const fieldPropNode = parentMap.get(opObj);
              if (fieldPropNode?.type === 'Property') {
                const fName = getPropertyKeyName(fieldPropNode as Property);
                if (fName && !fName.startsWith('$')) return fName;
              }
            }
          }
        }
      }
    }
  }
  return null;
}
