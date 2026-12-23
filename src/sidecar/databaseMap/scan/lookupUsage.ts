/**
 * The `$lookup` stages a database already uses: in saved queries, in the query history, and in
 * view definitions. A literal `from` / `localField` / `foreignField` triple is the strongest
 * evidence a reference can have short of the data, because a person wrote it.
 *
 * Code is PARSED, never run. The parse is lexical: it finds `db.<name>.aggregate(`, or
 * `db.getCollection('<name>').aggregate(`, and inside what follows it finds `$lookup` objects
 * whose three keys are string literals. A `$lookup` with `let` and a sub-pipeline has no
 * `localField`, and a field built at run time has no literal, so both are left out. Missing a
 * use costs one piece of evidence; inventing one would cost a wrong reference.
 */

export type LookupUse = {
  /** The collection the pipeline runs on. */
  source: string;
  localField: string;
  from: string;
  foreignField: string;
  /** Where the stage is: a saved query's name, `history`, or `view <name>`. */
  where: string;
};

const STRING = String.raw`(?:'([^'\\\n]*)'|"([^"\\\n]*)"|\x60([^\x60\\$]*)\x60)`;
const AGGREGATE_ON = new RegExp(
  String.raw`db\s*\.\s*(?:getCollection\s*\(\s*${STRING}\s*\)|([A-Za-z_$][\w$]*))\s*\.\s*aggregate\s*\(`,
  'g'
);
const KEY_VALUE = (key: string) => new RegExp(String.raw`["']?${key}["']?\s*:\s*${STRING}`);

function firstGroup(match: RegExpMatchArray | null): string | undefined {
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3] ?? match[4];
}

/** The text of the `{ … }` that opens at `open`, or `null` when the braces never close. */
function objectAt(code: string, open: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  return null;
}

/** Every literal `$lookup` in one piece of query code. */
export function lookupsInCode(code: string, where: string): LookupUse[] {
  const uses: LookupUse[] = [];
  const calls = [...code.matchAll(AGGREGATE_ON)];
  calls.forEach((call, index) => {
    const source = call[1] ?? call[2] ?? call[3] ?? call[4];
    if (!source || call.index === undefined) return;
    const start = call.index + call[0].length;
    const end = calls[index + 1]?.index ?? code.length;
    const body = code.slice(start, end);
    for (const stage of body.matchAll(/["']?\$lookup["']?\s*:\s*\{/g)) {
      if (stage.index === undefined) continue;
      const object = objectAt(body, stage.index + stage[0].length - 1);
      if (!object) continue;
      const from = firstGroup(object.match(KEY_VALUE('from')));
      const localField = firstGroup(object.match(KEY_VALUE('localField')));
      const foreignField = firstGroup(object.match(KEY_VALUE('foreignField')));
      if (from && localField && foreignField) {
        uses.push({ source, localField, from, foreignField, where });
      }
    }
  });
  return uses;
}

/** Every `$lookup` in a view's pipeline, which arrives as data rather than code. */
export function lookupsInPipeline(source: string, pipeline: unknown, where: string): LookupUse[] {
  if (!Array.isArray(pipeline)) return [];
  const uses: LookupUse[] = [];
  for (const stage of pipeline) {
    const lookup = (stage as { $lookup?: Record<string, unknown> } | null)?.$lookup;
    if (!lookup) continue;
    const { from, localField, foreignField } = lookup;
    if (
      typeof from === 'string' &&
      typeof localField === 'string' &&
      typeof foreignField === 'string'
    ) {
      uses.push({ source, localField, from, foreignField, where });
    }
  }
  return uses;
}

/** A lookup index: `source.localField → from.foreignField` to the places that use it. */
export type LookupIndex = Map<string, string[]>;

export const lookupKey = (source: string, localField: string, from: string, foreignField: string) =>
  `${source}\u0000${localField}\u0000${from}\u0000${foreignField}`;

export function indexLookups(uses: readonly LookupUse[]): LookupIndex {
  const index: LookupIndex = new Map();
  for (const use of uses) {
    const key = lookupKey(use.source, use.localField, use.from, use.foreignField);
    const places = index.get(key) ?? [];
    if (!places.includes(use.where)) places.push(use.where);
    index.set(key, places);
  }
  return index;
}
