/**
 * Reading a failed stage preview.
 *
 * `tab.executePreview` returns `(error as Error).message` and nothing else — no code, no
 * `codeName`, no stack (`sidecar/providers/mongodb/script/previewFeature.ts`) — so everything the builder can
 * say about a failure has to be recovered from that one string. Which is worth doing, because the
 * strings MongoDB produces are structured:
 *
 *   PlanExecutor error during aggregation :: caused by :: $add only supports numeric or date
 *   types, not string
 *
 * The part a user needs is the LAST link of that chain; the links before it name the machinery that
 * wrapped it. Printing the whole thing on one clipped line puts the actual cause off the right edge
 * as often as not.
 *
 * This module is where the string is taken apart, and it is not in the view because it
 * is pure text work with a table of known cases — the part worth having tests for.
 */
import { STAGE_DEFINITIONS } from './stageDefinitions';

/**
 * The families the builder treats differently. `cancelled` is the one that is not a fault:
 * a stage preview is a cancellable operation in the footer, so a user can end one themselves
 * and should not be shown a red box for having done it.
 */
export type StageErrorKind =
  'cancelled' | 'timeout' | 'syntax' | 'permission' | 'memory' | 'server';

export interface ParsedStageError {
  kind: StageErrorKind;
  /** Header label — what happened, in two or three words. */
  label: string;
  /** Badge text: the JS error class when the message carried one (`SyntaxError`, …). */
  errorType?: string;
  /** The root cause: the last `:: caused by ::` link, with any error-class prefix removed. */
  headline: string;
  /** The links that wrapped it, outermost first. Empty when the message had no chain. */
  context: string[];
  /** One line of advice, only for the cases below where there is something concrete to say. */
  hint?: string;
}

const CAUSED_BY = /\s*::\s*caused by\s*::\s*/;
const ERROR_CLASS = /^([A-Z][A-Za-z]*(?:Error|Exception)):\s*/;

/** Levenshtein distance, capped at nothing — the inputs are stage names, so a dozen chars. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j]! + 1,
        row[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * The stage operator `name` was probably meant to be, or `undefined` when nothing is close
 * enough to guess. Case-insensitive, because `$Group` is the same typo class as `$grup`.
 */
export function nearestStageOperator(name: string): string | undefined {
  const needle = name.toLowerCase();
  let best: { operator: string; d: number } | undefined;
  for (const { operator } of STAGE_DEFINITIONS) {
    const d = distance(needle, operator.toLowerCase());
    if (d === 0) return undefined; // spelled correctly — the failure is about something else
    if (!best || d < best.d) best = { operator, d };
  }
  // 3 lets `$addFeilds` through and keeps `$xyz` from matching `$out`.
  return best && best.d <= 3 ? best.operator : undefined;
}

function hintFor(kind: StageErrorKind, message: string): string | undefined {
  const unknownStage = message.match(/Unrecognized pipeline stage name: '?\$?([A-Za-z]+)'?/);
  if (unknownStage) {
    const typed = `$${unknownStage[1]}`;
    const guess = nearestStageOperator(typed);
    return guess
      ? `${typed} is not a pipeline stage. Did you mean ${guess}?`
      : `${typed} is not a pipeline stage — check the operator on this card.`;
  }

  const unknownExpression = message.match(/Unrecognized expression '(\$[A-Za-z]+)'/);
  if (unknownExpression) {
    return `${unknownExpression[1]} is not an expression this server knows — check the spelling, or whether it needs a newer MongoDB.`;
  }

  if (/FieldPath field names may not start with|starts with '\$'|start with '\$'/.test(message)) {
    return 'A key here must not begin with $ — quote the field name, or read it with $getField.';
  }

  if (/must contain exactly one field/.test(message)) {
    return 'A stage body holds one operator object. Split the extra top-level key into its own stage.';
  }

  if (kind === 'memory') {
    return 'The stage spilled past the 100 MB in-memory limit — put a $match before it, or run the pipeline from the editor with allowDiskUse.';
  }

  if (kind === 'timeout') {
    return 'The preview ran past this connection’s timeout. Keep the sample limit on, or index the fields this pipeline matches and sorts on.';
  }

  if (kind === 'permission') {
    return 'This connection’s user is not allowed to run that — check its roles on this database.';
  }

  if (/is not defined$/.test(message)) {
    return 'A stage body sees db, the shell helpers (ObjectId, ISODate, …) and the bundled libraries — nothing else from the tab.';
  }

  return undefined;
}

function kindOf(message: string, errorType: string | undefined): StageErrorKind {
  if (/\bcancell?ed\b/i.test(message)) return 'cancelled';
  if (/timed out|MaxTimeMSExpired|exceeded time limit/i.test(message)) return 'timeout';
  if (errorType === 'SyntaxError') return 'syntax';
  if (/not authorized|Unauthorized|requires authentication/i.test(message)) return 'permission';
  if (/exceeded memory limit|allowDiskUse|Sort exceeded/i.test(message)) return 'memory';
  return 'server';
}

const LABELS: Record<StageErrorKind, string> = {
  cancelled: 'Preview cancelled',
  timeout: 'Preview timed out',
  syntax: 'Stage body is invalid',
  permission: 'Not permitted',
  memory: 'Out of memory',
  server: 'Stage failed'
};

/**
 * Take a preview failure apart: chain → root cause + context, plus the family and (when there is
 * something worth saying) one line of advice. A missing message falls back to generic wording.
 */
export function parseStageError(raw: string | undefined): ParsedStageError {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { kind: 'server', label: LABELS.server, headline: 'Unknown error', context: [] };
  }

  const links = trimmed.split(CAUSED_BY).filter((link) => link.length > 0);
  const last = links[links.length - 1] ?? trimmed;
  const classMatch = last.match(ERROR_CLASS);
  const errorType = classMatch?.[1];
  const headline = errorType ? last.slice(classMatch![0].length).trim() : last;
  const kind = kindOf(trimmed, errorType);

  return {
    kind,
    label: LABELS[kind],
    errorType,
    headline: headline || last,
    context: links.slice(0, -1),
    hint: hintFor(kind, trimmed)
  };
}

/**
 * The EARLIER stage a failure names, as its pipeline index, or `null`.
 *
 * A preview runs the pipeline down to the stage whose Run to here was pressed, so the error lands
 * on that stage even when MongoDB rejected one above it. The message often says which, as in
 * `$group the field 'total' must be an accumulator object`. When the message names exactly one
 * stage operator, and exactly one enabled stage above the target uses it, that stage is the answer.
 * Anything less certain answers `null`, because a wrong pointer is worse than none.
 */
export function findNamedEarlierStage(
  raw: string | undefined,
  prefix: ReadonlyArray<{ operator: string; enabled: boolean }>
): number | null {
  if (!raw || prefix.length < 2) return null;
  const known = new Set(STAGE_DEFINITIONS.map((s) => s.operator));
  const named = new Set((raw.match(/\$[A-Za-z]+/g) ?? []).filter((op) => known.has(op)));
  if (named.size !== 1) return null;
  const [operator] = [...named];
  const target = prefix.length - 1;
  if (prefix[target]!.operator === operator) return null;
  const users = prefix
    .slice(0, target)
    .flatMap((stage, i) => (stage.enabled && stage.operator === operator ? [i] : []));
  return users.length === 1 ? users[0]! : null;
}
