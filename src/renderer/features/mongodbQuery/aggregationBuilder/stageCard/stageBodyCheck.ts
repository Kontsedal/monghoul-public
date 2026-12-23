/**
 * What a stage row says about its body before anything runs: a syntax error, an empty body, or a
 * value of the wrong kind for its operator, such as `$limit: {}`. Catching the last two here
 * saves a round trip to the server.
 *
 * It reads the body's TEXT. A value it cannot classify without running it, such as a variable or
 * a call, passes: the kept code before the pipeline can define it (`KeptCode`).
 *
 * The syntax check parses with acorn and runs nothing. The webview's Content Security Policy
 * allows no `eval`, so `new Function` would throw there and flag nothing. acorn is about 150 KB,
 * so the stage card loads this module when it first checks a stage, off the tab's start path.
 */

import { Parser } from 'acorn';
import { closingBracket, skipTrivia, splitComments } from '../codegen/stageBodyScanner';
import { getStageDefinition } from '../stageDefinitions';

export interface StageBodyProblem {
  /** The word on the stage row (`StageStateSlot`). */
  label: 'Syntax error' | 'Empty' | 'Wrong type' | 'Out of range';
  /** The sentence under an open stage, and the row's tooltip. */
  message: string;
}

type BodyKind = 'object' | 'array' | 'string' | 'number';

/** The kinds a stage takes, where it is not an object alone. */
const STAGE_KINDS: Record<string, readonly BodyKind[]> = {
  $limit: ['number'],
  $skip: ['number'],
  $count: ['string'],
  $sortByCount: ['string', 'object'],
  $replaceWith: ['string', 'object'],
  $redact: ['string', 'object'],
  $unwind: ['string', 'object'],
  $unset: ['string', 'array'],
  $out: ['string', 'object'],
  $merge: ['string', 'object'],
  $unionWith: ['string', 'object'],
  $documents: ['array', 'object']
};

const KIND_WORDS: Record<BodyKind, string> = {
  object: 'an object',
  array: 'an array',
  string: 'a string',
  number: 'a number'
};

/** The kind of literal `code` is, or `null` for anything else (a variable, a call, an expression). */
function literalKind(code: string): BodyKind | null {
  const first = code[0];
  if (first === '{' || first === '[') {
    return closingBracket(code, 0) === code.length - 1
      ? first === '{'
        ? 'object'
        : 'array'
      : null;
  }
  if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(code)) return 'number';
  if ((first === '"' || first === "'") && code.length > 1 && code.at(-1) === first) {
    // One literal, not `"a" + "b"`: the closing quote is the only unescaped one after the first.
    const inner = code.slice(1, -1);
    return new RegExp(`(^|[^\\\\])${first}`).test(inner) ? null : 'string';
  }
  return null;
}

/** What the body is wrapped in, as the run wraps it. The line break lets it end in a comment. */
const PREFIX = 'return (';

/** acorn's error: its message ends in `(line:column)`, and `loc` holds the same place. */
interface AcornSyntaxError extends SyntaxError {
  pos: number;
  loc: { line: number; column: number };
}

/** The parser's message for a body that does not parse, placed in the body as written. */
function syntaxError(body: string): string | null {
  try {
    Parser.parse(`${PREFIX}${body}\n)`, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true
    });
    return null;
  } catch (e) {
    if (!(e instanceof SyntaxError) || !('loc' in e)) return null;
    const { pos, loc } = e as AcornSyntaxError;
    const message = e.message.replace(/\s*\(\d+:\d+\)$/, '');
    if (pos >= PREFIX.length + body.length) return `${message} at the end of the stage.`;
    const column = loc.line === 1 ? loc.column - PREFIX.length : loc.column;
    return `${message} on line ${loc.line}, column ${column + 1}.`;
  }
}

/** The number rules of `$limit` and `$skip`, which the server applies to the value. */
function numberProblem(operator: string, value: number): string | null {
  if (operator === '$limit' && !(Number.isInteger(value) && value > 0)) {
    return '$limit takes a whole number above 0.';
  }
  if (operator === '$skip' && !(Number.isInteger(value) && value >= 0)) {
    return '$skip takes a whole number of 0 or more.';
  }
  return null;
}

/** The problem with a stage body, or `null` when the row has nothing to say. */
export function checkStageBody(operator: string, body: string): StageBodyProblem | null {
  const trimmed = body.trim();
  const start = skipTrivia(trimmed, 0);
  if (start === trimmed.length) {
    return { label: 'Empty', message: `${operator} needs a value.` };
  }
  const syntax = syntaxError(trimmed);
  if (syntax) return { label: 'Syntax error', message: syntax };

  // An operator the catalog does not know: the server says what it takes.
  if (!getStageDefinition(operator)) return null;
  const code = splitComments(trimmed)?.code.trim();
  const kind = code ? literalKind(code) : null;
  if (!code || kind === null) return null;

  const kinds = STAGE_KINDS[operator] ?? ['object'];
  if (!kinds.includes(kind)) {
    const words = kinds.map((k) => KIND_WORDS[k]).join(' or ');
    return { label: 'Wrong type', message: `${operator} takes ${words}.` };
  }
  const message = kind === 'number' ? numberProblem(operator, Number(code)) : null;
  // A number is the right type: a bad one is out of range.
  return message ? { label: 'Out of range', message } : null;
}
