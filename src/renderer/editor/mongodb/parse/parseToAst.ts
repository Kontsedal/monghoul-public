/**
 * Wraps acorn-loose to parse JavaScript code into an ESTree AST.
 * acorn-loose is error-tolerant: it always produces a valid AST,
 * even for incomplete or invalid code (which is normal during typing).
 */

import * as acornLoose from 'acorn-loose';
import type { Node, Program } from 'estree';

/**
 * Parse a full editor text into an ESTree AST.
 * The result is always valid — acorn-loose inserts synthetic nodes
 * for incomplete constructs.
 */
export function parseFullText(text: string): Program {
  return acornLoose.parse(text, {
    ecmaVersion: 'latest',
    sourceType: 'module'
  }) as unknown as Program;
}

/**
 * Parse a standalone expression (e.g. a stage body like `{ status: "active" }`).
 * Wraps in parentheses to avoid block-vs-object ambiguity, with newlines to
 * preserve line numbers.
 */
export function parseExpression(text: string): Node | null {
  const wrapped = `(\n${text}\n)`;
  const ast = parseFullText(wrapped);
  const stmt = ast.body[0];
  if (stmt?.type === 'ExpressionStatement') {
    return stmt.expression;
  }
  return null;
}
