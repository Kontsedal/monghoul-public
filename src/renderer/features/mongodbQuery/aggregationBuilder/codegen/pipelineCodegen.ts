import { collectionCall } from '@shared/codeLiterals';
import { findAsAggregateCode } from './findAsPipeline';
import { closingBracket, endsInLineComment, skipTrivia, splitComments } from './stageBodyScanner';

export interface PipelineStage {
  id: string;
  operator: string;
  body: string;
  enabled: boolean;
  collapsed: boolean;
}

/**
 * The code around the aggregate call, as typed, written back on every edit so an options argument
 * or `.toArray()` survives. Read from the tab's code each time, never saved with the stages.
 */
export interface KeptCode {
  /** The code before `db.`, such as a statement that sets a variable. */
  before: string;
  /** The code between the array's `]` and the call's `)`, such as `, { allowDiskUse: true }`. */
  afterArray: string;
  /** The code after the call's `)`, such as `.toArray()` or a statement after it. */
  after: string;
}

/** Pipeline code from the stages, inside the kept code when there is any. */
export function generatePipelineCode(
  collectionName: string,
  stages: PipelineStage[],
  kept?: KeptCode
): string {
  const enabledStages = stages.filter((s) => s.enabled);

  const stageStrings = enabledStages.map(stageCode);

  const pipeline = enabledStages.length === 0 ? '[]' : `[\n${stageStrings.join(',\n')}\n]`;
  // The name is the database's data: a literal, so a quote in it stays a quote.
  const call = `${collectionCall(collectionName)}.aggregate(${pipeline}${kept?.afterArray ?? ''})`;

  return kept ? `${kept.before}${call}${kept.after}` : call;
}

/**
 * One stage as a pipeline element. Leading comments go above it, where `parseStageObjects` reads
 * them; ` }` gets its own line after a trailing line comment, which would swallow it.
 */
function stageCode(stage: PipelineStage): string {
  const body = stage.body.trim();
  const start = skipTrivia(body, 0);
  // A body that is only comments stays one, so the stage still shows that it has no value.
  const hoist = start > 0 && start < body.length;
  // The lines inside a block comment keep their indent, because it is part of the comment's text.
  const lead = hoist
    ? body
        .slice(0, start)
        .trim()
        .split('\n')
        .map((line, i) =>
          i === 0 || /^\s*\/\//.test(line) ? `  ${line.trimStart()}\n` : `${line}\n`
        )
        .join('')
    : '';
  const value = hoist ? body.slice(start) : body;
  const close = endsInLineComment(value) ? '\n  }' : ' }';
  return `${lead}  { ${stage.operator}: ${value}${close}`;
}

/**
 * A stage body with formatting differences removed; comments, strings and regexes stay. When unsure
 * it answers "different", so the code wins.
 */
export function canonicalBody(body: string): string {
  let out = '';
  // The last character outside whitespace and comments. A `/` after a value is a division.
  let last = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    const next = body[i + 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < body.length && body[j] !== ch) j += body[j] === '\\' ? 2 : 1;
      const inner = body.slice(i + 1, j);
      let k = j + 1;
      while (k < body.length && /\s/.test(body[k]!)) k++;
      const isKey = ch !== '`' && body[k] === ':' && /^[A-Za-z_$][\w$]*$/.test(inner);
      out += isKey ? inner : ch === '`' ? `\`${inner}\`` : `"${inner}"`;
      i = j;
      last = ch;
    } else if (ch === '/' && next === '/') {
      const end = body.indexOf('\n', i);
      const stop = end === -1 ? body.length : end;
      // The line break stays, so the code after the comment cannot join it.
      out += `${body.slice(i, stop).trimEnd()}\n`;
      i = stop;
    } else if (ch === '/' && next === '*') {
      const end = body.indexOf('*/', i + 2);
      const stop = end === -1 ? body.length : end + 2;
      out += body.slice(i, stop);
      i = stop - 1;
    } else if (ch === '/' && (last === '' || '(,=:[!&|?{};'.includes(last))) {
      let j = i + 1;
      let inClass = false;
      for (; j < body.length && body[j] !== '\n'; j++) {
        const c = body[j];
        if (c === '\\') j++;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      j++;
      while (j < body.length && /[a-z]/i.test(body[j]!)) j++;
      out += body.slice(i, j);
      i = j - 1;
      last = '/';
    } else if (ch === '}' || ch === ']') {
      // Only punctuation can leave a `,` last: a string ends with its quote, a regex with `/` or
      // a flag, a comment with `*/` or a line break.
      if (out.endsWith(',')) out = out.slice(0, -1);
      out += ch;
      last = ch;
    } else if (!/\s/.test(ch)) {
      out += ch;
      last = ch;
    }
  }
  return out;
}

/** Same code apart from formatting; the synchronous check before `describesSamePipeline`. */
export function sameCodeText(a: string, b: string): boolean {
  const strip = (code: string) => canonicalBody(code).replace(/;+$/, '');
  return strip(a) === strip(b);
}

/**
 * Saved stages still generate `parsed`'s pipeline; skipped stages and kept code are not compared.
 */
export async function describesSamePipeline(
  collectionName: string,
  stages: PipelineStage[],
  parsed: { collectionName: string; stages: PipelineStage[] }
): Promise<boolean> {
  const again = await parsePipelineCode(generatePipelineCode(collectionName, stages));
  if (!again || again.collectionName !== parsed.collectionName) return false;
  if (again.stages.length !== parsed.stages.length) return false;
  return again.stages.every(
    (stage, i) =>
      stage.operator === parsed.stages[i]!.operator &&
      canonicalBody(stage.body) === canonicalBody(parsed.stages[i]!.body)
  );
}

/**
 * An aggregate call in any of three spellings, allowing whitespace around each `.` as formatted
 * chains have.
 */
const AGGREGATE_CALL =
  /db\s*\.\s*(?:collection\(\s*['"]([^'"]+)['"]\s*\)|getCollection\(\s*['"]([^'"]+)['"]\s*\)|([a-zA-Z_]\w*))\s*\.\s*aggregate\s*\(/;

/** Where the first aggregate call sits in a piece of code. */
interface PipelineCall {
  collectionName: string;
  /** The text between the pipeline array's brackets. */
  arrayContent: string;
  /** Where `arrayContent` starts in the code: the index after the array's `[`. */
  arrayStart: number;
  kept: KeptCode;
}

/**
 * The first aggregate call, or null. The search starts at the regex's end, since a second
 * `indexOf` would reject the whitespace the regex accepts.
 */
function locatePipelineCall(code: string): PipelineCall | null {
  const head = AGGREGATE_CALL.exec(code);
  if (!head) return null;
  const collectionName = head[1] || head[2] || head[3];
  if (!collectionName) return null;

  // The call's own `(`, the last character the regex matched.
  const callOpen = head.index + head[0].length - 1;
  let arrayOpen = callOpen + 1;
  while (arrayOpen < code.length && /\s/.test(code[arrayOpen]!)) arrayOpen++;
  // `aggregate(pipeline)` or a comment before the array: the builder cannot hold it.
  if (code[arrayOpen] !== '[') return null;
  const arrayClose = closingBracket(code, arrayOpen);
  const callClose = closingBracket(code, callOpen);
  if (arrayClose === -1 || callClose === -1) return null;

  return {
    collectionName,
    arrayContent: code.slice(arrayOpen + 1, arrayClose),
    arrayStart: arrayOpen + 1,
    kept: {
      before: code.slice(0, head.index),
      afterArray: code.slice(arrayClose + 1, callClose),
      after: code.slice(callClose + 1)
    }
  };
}

/** The kept code without formatting, so the seed's first check loads no formatter. */
export function keptCodeOf(code: string): KeptCode | undefined {
  return locatePipelineCall(code)?.kept;
}

/**
 * The stages write the whole array back; a variable, spread or non-stage element would be deleted.
 * Code and comments are compared apart, since comments move into stage bodies.
 */
function holdsWholeArray(arrayContent: string, stages: PipelineStage[]): boolean {
  // The line breaks before `}` and `]`: a body and the array can end in a line comment.
  const rebuilt = splitComments(`[${stages.map((s) => `{${s.operator}:${s.body}\n}`).join(',')}]`);
  const original = splitComments(`[${arrayContent}\n]`);
  if (!rebuilt || !original) return false;
  return (
    canonicalBody(rebuilt.code) === canonicalBody(original.code) &&
    JSON.stringify(rebuilt.comments) === JSON.stringify(original.comments)
  );
}

/** The offset of a stage's `{`, for Edit in Code Editor; null when absent. */
export function stageOffsetInCode(code: string, stageIndex: number): number | null {
  const call = locatePipelineCall(code);
  if (!call) return null;
  const end = call.arrayStart + call.arrayContent.length;
  let found = 0;
  for (let i = call.arrayStart; i < end; ) {
    i = skipTrivia(code, i);
    if (i === -1 || i >= end || code[i] === ']') return null;
    if (code[i] === ',') {
      i++;
      continue;
    }
    if (code[i] !== '{') return null;
    if (found === stageIndex) return i;
    const close = closingBracket(code, i);
    if (close === -1) return null;
    i = close + 1;
    found++;
  }
  return null;
}

/** A pipeline the builder can hold, read out of a tab's code. */
export interface ParsedPipeline {
  collectionName: string;
  stages: PipelineStage[];
  kept: KeptCode;
}

/** Read code back into stages, or null; a `find()` chain reads as its equivalent pipeline. */
export async function parsePipelineCode(code: string): Promise<ParsedPipeline | null> {
  // Format the entire code first so extracted stage bodies are already pretty
  let formatted = code.trim();
  try {
    const { formatCode } = await import('@renderer/editor/formatCode');
    formatted = (await formatCode(formatted)).trim();
  } catch {
    // Prettier failed (syntax errors etc.) — parse the raw code
  }

  const call = locatePipelineCall(formatted);
  if (!call) {
    // The rewritten code holds an aggregate call, so this reads it once and does not come back.
    const asAggregate = locatePipelineCall(code) ? null : findAsAggregateCode(code);
    return asAggregate === null ? null : parsePipelineCode(asAggregate);
  }

  const arrayContent = call.arrayContent.trim();
  const stages = arrayContent ? parseStageObjects(arrayContent) : [];
  if (!holdsWholeArray(arrayContent, stages)) return null;

  // The kept code comes from the code as it was typed, so a builder edit does not reformat it.
  // The formatted copy is the fallback, for a call the raw text spells in a way the regex misses.
  const raw = locatePipelineCall(code);
  const sameCall =
    raw?.collectionName === call.collectionName &&
    canonicalBody(`[${raw.arrayContent}]`) === canonicalBody(`[${call.arrayContent}]`);

  return { collectionName: call.collectionName, stages, kept: sameCall ? raw.kept : call.kept };
}

/**
 * Stage objects from the array content. A comment on a stage's line ends that stage's body; any
 * other goes to the start of the next body; a trailing one ends the last.
 */
function parseStageObjects(content: string): PipelineStage[] {
  const stages: PipelineStage[] = [];
  /** The comments above the next stage. */
  let leading: string[] = [];
  /** No line break since the last stage closed, so a comment here is about that stage. */
  let onStageLine = false;
  let i = 0;

  while (i < content.length) {
    const ch = content[i]!;
    if (ch === '\n') onStageLine = false;
    if (/[\s,]/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '/' && (content[i + 1] === '/' || content[i + 1] === '*')) {
      const isLine = content[i + 1] === '/';
      const stop = isLine ? content.indexOf('\n', i) : content.indexOf('*/', i + 2);
      if (!isLine && stop === -1) break;
      const commentEnd = isLine ? (stop === -1 ? content.length : stop) : stop + 2;
      const comment = content.slice(i, commentEnd).trimEnd();
      const previous = stages.at(-1);
      if (onStageLine && previous) previous.body = `${previous.body} ${comment}`;
      else leading.push(comment);
      i = commentEnd;
      continue;
    }

    // Anything else that is not a stage object: `holdsWholeArray` turns the pipeline down.
    if (ch !== '{') break;
    const close = closingBracket(content, i);
    if (close === -1) break;
    const objStr = content.slice(i, close + 1);
    i = close + 1;

    const stageMatch = objStr.match(/^\{\s*(\$\w+)\s*:\s*/);
    if (!stageMatch) continue;
    const rawBody = objStr.substring(stageMatch[0].length, objStr.length - 1).trim();
    stages.push({
      id: crypto.randomUUID(),
      operator: stageMatch[1]!,
      body: [...leading, dedent(rawBody)].join('\n'),
      enabled: true,
      collapsed: false
    });
    leading = [];
    onStageLine = true;
  }

  const last = stages.at(-1);
  if (last && leading.length > 0) last.body = [last.body, ...leading].join('\n');
  return stages;
}

/** Strip common leading whitespace from all lines. */
function dedent(text: string): string {
  const lines = text.split('\n');
  if (lines.length <= 1) return text;
  // Find minimum indentation of non-empty lines (skip first line — it's inline after the operator)
  const indents = lines
    .slice(1)
    .filter((l) => l.trim())
    .map((l) => l.match(/^(\s*)/)![1]!.length ?? 0);
  if (indents.length === 0) return text;
  const minIndent = Math.min(...indents);
  if (minIndent === 0) return text;
  return lines.map((l, i) => (i === 0 ? l : l.slice(minIndent))).join('\n');
}
