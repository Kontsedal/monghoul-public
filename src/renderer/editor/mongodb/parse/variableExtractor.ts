/**
 * AST-based extraction of user-defined $$ variables from MongoDB expressions.
 * Replaces the regex-based version which broke on nested objects.
 *
 * Handles: $let vars, $lookup let, $map/$filter as, $reduce implicit vars.
 */

import type { Node, ObjectExpression } from 'estree';
import {
  findProperty,
  getPropertyKeyName,
  getStringPropertyValue,
  type NodeFields
} from './astWalkers';
import { parseExpression, parseFullText } from './parseToAst';
import type { ExtractedVariable } from './types';

/**
 * Extract all user-defined $$ variables from an AST node.
 * Recursively walks the tree looking for variable-defining patterns.
 */
export function extractUserVariablesFromAst(node: Node): ExtractedVariable[] {
  const vars: ExtractedVariable[] = [];
  const seen = new Set<string>();

  const add = (name: string, source: ExtractedVariable['source'], detail: string) => {
    const fullName = `$$${name}`;
    if (!seen.has(fullName)) {
      seen.add(fullName);
      vars.push({ name: fullName, source, detail });
    }
  };

  const walk = (n: Node) => {
    if (n.type === 'ObjectExpression') {
      const obj = n as ObjectExpression;

      // ── $let: { vars: { varName: expr, ... }, in: ... } ──
      const letProp = findProperty(obj, '$let');
      if (letProp && letProp.value.type === 'ObjectExpression') {
        const letObj = letProp.value as ObjectExpression;
        const varsProp = findProperty(letObj, 'vars');
        if (varsProp && varsProp.value.type === 'ObjectExpression') {
          const varsObj = varsProp.value as ObjectExpression;
          for (const p of varsObj.properties) {
            if (p.type !== 'Property') continue;
            const varName = getPropertyKeyName(p);
            if (varName && !varName.startsWith('$')) {
              add(varName, '$let', '$let variable');
            }
          }
        }
      }

      // ── $lookup: { let: { varName: expr, ... }, pipeline: [...] } ──
      const lookupProp = findProperty(obj, '$lookup');
      if (lookupProp && lookupProp.value.type === 'ObjectExpression') {
        const lookupObj = lookupProp.value as ObjectExpression;
        const letInLookup = findProperty(lookupObj, 'let');
        if (letInLookup && letInLookup.value.type === 'ObjectExpression') {
          const letObj = letInLookup.value as ObjectExpression;
          for (const p of letObj.properties) {
            if (p.type !== 'Property') continue;
            const varName = getPropertyKeyName(p);
            if (varName && !varName.startsWith('$')) {
              add(varName, '$lookup', '$lookup let variable');
            }
          }
        }
      }

      // ── $map / $filter: { ..., as: "varName", ... } ──
      for (const opName of ['$map', '$filter'] as const) {
        const opProp = findProperty(obj, opName);
        if (opProp && opProp.value.type === 'ObjectExpression') {
          const opObj = opProp.value as ObjectExpression;
          const asValue = getStringPropertyValue(opObj, 'as');
          if (asValue) {
            add(asValue, opName, `${opName} iteration variable`);
          }
        }
      }

      // ── $reduce: implicit $$this and $$value ──
      const reduceProp = findProperty(obj, '$reduce');
      if (reduceProp) {
        add('this', '$reduce', '$reduce current element');
        add('value', '$reduce', '$reduce accumulator');
      }
    }

    // Recurse into all child nodes
    for (const key of Object.keys(n)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range')
        continue;
      const val = (n as Node & NodeFields)[key];
      if (val && typeof val === 'object') {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item.type === 'string') walk(item as Node);
          }
        } else if (typeof val.type === 'string') {
          walk(val as Node);
        }
      }
    }
  };

  walk(node);
  return vars;
}

/**
 * Extract user-defined $$ variables from a code string.
 * Backward-compatible overload that parses text first.
 */
export function extractUserVariables(text: string): ExtractedVariable[] {
  const node = parseExpression(text.trim());
  if (!node) {
    // Fallback: try parsing as a full program
    return extractUserVariablesFromAst(parseFullText(text));
  }
  return extractUserVariablesFromAst(node);
}
