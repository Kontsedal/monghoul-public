/**
 * Lighter analysis function for StageEditor.
 * The stage operator is already known (passed as a prop), so we only need:
 * - Library call detection
 * - Operator value field detection (for enum suggestions)
 * - User variable extraction
 */

import type { Program } from 'estree';
import {
  buildParentMap,
  detectOperatorValueField,
  findNodeAtOffset,
  isInLibraryCallChain
} from './astWalkers';
import { parseFullText } from './parseToAst';
import type { StageBodyAnalysis } from './types';
import { extractUserVariablesFromAst } from './variableExtractor';

/**
 * Parse stage body text, handling the JS block-vs-object ambiguity.
 * Stage bodies like `{ status: "active" }` would be parsed as block statements
 * by a normal JS parser. We wrap with parens to force expression parsing,
 * while adjusting offsets so cursor positions remain correct.
 */
function parseStageText(text: string): { ast: Program; offset: number } {
  // If text starts with { or whitespace then {, wrap to force expression parsing
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed === '') {
    // Wrap: "(\n" + text + "\n)" — the 2-char prefix shifts offsets
    const wrapped = `(\n${text}\n)`;
    return { ast: parseFullText(wrapped), offset: 2 };
  }
  return { ast: parseFullText(text), offset: 0 };
}

/**
 * Analyze a stage editor's text at a given cursor offset.
 * Returns the context needed for stage-specific completions.
 *
 * @param fullText - The full stage editor text
 * @param cursorOffset - The 0-based character offset of the cursor
 */
export function analyzeStageBody(fullText: string, cursorOffset: number): StageBodyAnalysis {
  const { ast, offset } = parseStageText(fullText);
  const parentMap = buildParentMap(ast);
  const cursorNode = findNodeAtOffset(ast, cursorOffset + offset);

  const result: StageBodyAnalysis = {
    insideLibraryCall: false,
    operatorValueField: null,
    userVariables: []
  };

  if (!cursorNode) return result;

  result.insideLibraryCall = isInLibraryCallChain(cursorNode, parentMap);
  if (result.insideLibraryCall) return result;

  result.operatorValueField = detectOperatorValueField(cursorNode, parentMap);
  result.userVariables = extractUserVariablesFromAst(ast);

  return result;
}
