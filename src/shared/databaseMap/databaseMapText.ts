/**
 * The Database Map's words: evidence lines, the "why likely" sentence, the shape of a
 * relationship, and the `$lookup` stage that follows it. The tab's inspector and the MCP tools
 * both read these, so an assistant and a user are told the same thing.
 *
 * Every sentence says how much was looked at ("31 of 32 sampled ObjectIds"), because a sample is
 * what the map knows and the whole collection is not.
 */

import { stringLiteral } from '../codeLiterals';
import type {
  DatabaseMapCollectionKind,
  DatabaseMapRelationship,
  RelationshipEnd,
  RelationshipEvidence
} from './databaseMap';
import { SCAN_LIMITS } from './databaseMap';
import { shortOfVerified, TIER_RULES, valuesNeeded } from './databaseMapScoring';

type EvidenceOutcome = 'ok' | 'warn' | 'no';
export type EvidenceLine = { outcome: EvidenceOutcome; text: string };

/** `ObjectIds`, `strings`, `numbers`: the plural a count takes. */
function pluralType(type: string): string {
  switch (type) {
    case 'ObjectId':
      return 'ObjectIds';
    case 'UUID':
      return 'UUIDs';
    case 'string':
      return 'strings';
    case 'number':
    case 'Int32':
    case 'Long':
      return 'numbers';
    default:
      return 'values';
  }
}

/** A node's kind as the map names it. */
export const KIND_LABEL: Record<DatabaseMapCollectionKind, string> = {
  collection: 'Collection',
  view: 'View',
  timeseries: 'Collection',
  table: 'Table',
  'materialized-view': 'Materialized view'
};

/** An end as the map writes it: a field path, or a relation and its columns in key order. */
export function endLabel(end: RelationshipEnd): string {
  return end.columns
    ? `${end.collection} (${end.columns.join(', ')})`
    : `${end.collection}.${end.path}`;
}

/** `customers` for a reference to `_id`, `coupons.code` for any other field. */
export function targetLabel(target: { collection: string; path: string }): string {
  return target.path === '_id' ? target.collection : `${target.collection}.${target.path}`;
}

const UNKNOWN_REASON: Record<NonNullable<RelationshipEvidence['valuesUnknown']>, string> = {
  timeout: `it did not answer within ${SCAN_LIMITS.commandMs / 1000} seconds`,
  unauthorized: 'this login may not read it',
  error: 'the lookup failed',
  'not-checked': 'the scan did not look them up'
};

function querySentence(sources: readonly string[], uses: number): string {
  const views = sources.filter((where) => where.startsWith('view ')).length;
  const history = sources.includes('history');
  const saved = sources.length - views - (history ? 1 : 0);
  const parts: string[] = [];
  if (saved > 0) parts.push(`${saved} saved ${saved === 1 ? 'query' : 'queries'}`);
  if (views > 0) parts.push(`${views} ${views === 1 ? 'view' : 'views'}`);
  if (history) parts.push('the query history');
  return parts.length > 0 ? `$lookup in ${parts.join(', ')}` : `$lookup in ${uses} places`;
}

/**
 * The evidence list the inspector prints, one line per piece, strongest first. A SQL line has no
 * saved `$lookup` to count, so `sql` leaves that line out.
 */
export function evidenceLines(
  relationship: DatabaseMapRelationship,
  options: { sql?: boolean } = {}
): EvidenceLine[] {
  const evidence = relationship.evidence;
  const { source, target } = relationship;
  const sourceField = `${source.collection}.${source.path}`;
  if (!evidence) return [{ outcome: 'no', text: 'Added by hand. Its values were not checked.' }];
  if (evidence.rule === 'gridfs') {
    return [
      {
        outcome: 'ok',
        text: `GridFS keeps a file's chunks in ${source.collection}, and files_id points at ${target.collection}`
      }
    ];
  }

  const lines: EvidenceLine[] = [];
  const values = evidence.values;
  if (values) {
    const ratio = values.tested > 0 ? values.matched / values.tested : 0;
    const outcome: EvidenceOutcome =
      ratio < TIER_RULES.rejectRatio
        ? 'no'
        : ratio >= TIER_RULES.verifiedMinRatio && values.tested >= valuesNeeded(evidence)
          ? 'ok'
          : 'warn';
    lines.push({
      outcome,
      text: `${values.matched} of ${values.tested} sampled ${pluralType(values.valueType)} found in ${targetLabel(target)}`
    });
  } else if (evidence.valuesUnknown) {
    lines.push({
      outcome: 'no',
      text: `Values not checked: ${evidence.valuesUnknown === 'not-checked' ? UNKNOWN_REASON['not-checked'] : `${target.collection}: ${UNKNOWN_REASON[evidence.valuesUnknown]}`}`
    });
  }

  if (evidence.rivals.length > 0) {
    lines.push({ outcome: 'warn', text: rivalsText(evidence) });
  } else if (values && evidence.rivalsChecked > 0) {
    lines.push({
      outcome: 'ok',
      text: `None of the other ${evidence.rivalsChecked} collections checked holds these values`
    });
  }

  const leaf = source.path.slice(source.path.lastIndexOf('.') + 1);
  switch (evidence.nameMatch) {
    case 'exact':
      lines.push({ outcome: 'ok', text: `${leaf} names ${target.collection}` });
      break;
    case 'partial':
      lines.push({ outcome: 'ok', text: `${leaf} ends in a name for ${target.collection}` });
      break;
    case 'self':
      lines.push({ outcome: 'ok', text: `${leaf} points into its own collection` });
      break;
    default:
      lines.push({ outcome: 'no', text: `${leaf} names no collection` });
  }
  if (evidence.dbRef) {
    lines.push({ outcome: 'ok', text: `DBRefs in ${sourceField} name ${target.collection}` });
  }

  const valueType = values?.valueType ?? dominantType(evidence);
  if (valueType) {
    if (values && values.matched > 0) {
      lines.push({ outcome: 'ok', text: `${valueType} on both sides` });
    } else if (evidence.targetType && evidence.targetType !== valueType) {
      lines.push({
        outcome: 'warn',
        text: `${valueType} here, ${evidence.targetType} in ${target.collection}.${target.path}`
      });
    } else if (evidence.targetType) {
      lines.push({ outcome: 'ok', text: `${valueType} on both sides` });
    }
  }
  const mixed = mixedLine(evidence, valueType);
  if (mixed) lines.push(mixed);

  if (!options.sql || evidence.queryUses > 0) {
    lines.push(
      evidence.queryUses > 0
        ? { outcome: 'ok', text: querySentence(evidence.querySources, evidence.queryUses) }
        : { outcome: 'no', text: 'No saved query uses it' }
    );
  }

  if (evidence.sourceIndexed === true) {
    lines.push({ outcome: 'ok', text: `${sourceField} is indexed` });
  } else if (evidence.sourceIndexed === false) {
    lines.push({ outcome: 'warn', text: `${sourceField} has no index` });
  }
  if (target.path !== '_id' && evidence.targetUnique) {
    lines.push({ outcome: 'ok', text: `${target.collection}.${target.path} has a unique index` });
  }
  return lines;
}

function dominantType(evidence: RelationshipEvidence): string | undefined {
  let best: string | undefined;
  let bestCount = 0;
  for (const [type, count] of Object.entries(evidence.sourceTypes)) {
    if (type === 'null' || type === 'undefined') continue;
    if (count > bestCount) {
      best = type;
      bestCount = count;
    }
  }
  return best;
}

function mixedLine(
  evidence: RelationshipEvidence,
  valueType: string | undefined
): EvidenceLine | null {
  if (!valueType) return null;
  const entries = Object.entries(evidence.sourceTypes).filter(
    ([type]) => type !== valueType && type !== 'DBRef' && type !== 'null' && type !== 'undefined'
  );
  if (entries.length === 0) return null;
  const total = Object.values(evidence.sourceTypes).reduce((sum, n) => sum + n, 0);
  const [otherType, otherCount] = entries.sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return {
    outcome: 'warn',
    text: `${otherCount} of ${total} sampled values are ${pluralType(otherType)}`
  };
}

/** What the rivals of a line share with its target: most of the values, or the name. */
function rivalsText(evidence: RelationshipEvidence): string {
  const one = evidence.rivals.length === 1;
  const names = evidence.rivals.join(', ');
  if (evidence.rivalsByName) return `${names} ${one ? 'has' : 'have'} the same name too`;
  return `${names} also ${one ? 'holds' : 'hold'} most of these values`;
}

/** The sentence under a Likely relationship: which rule it missed. `null` when it missed none. */
export function whyNotVerified(relationship: DatabaseMapRelationship): string | null {
  const evidence = relationship.evidence;
  if (!evidence) return null;
  const reason = shortOfVerified(evidence, relationship.target.path, relationship.score);
  const leaf = relationship.source.path.slice(relationship.source.path.lastIndexOf('.') + 1);
  const values = evidence.values;
  switch (reason) {
    case 'values-alone':
      return `Found by values alone. The name ${leaf} matches no collection, so the map will not call it verified until you confirm it.`;
    case 'too-few-values':
      return `Only ${values?.tested ?? 0} ${values?.tested === 1 ? 'value was' : 'values were'} in the sample, and verifying needs ${valuesNeeded(evidence)}.`;
    case 'not-checked':
      return evidence.valuesUnknown && evidence.valuesUnknown !== 'not-checked'
        ? `Its values were not checked, because ${relationship.target.collection} ${evidence.valuesUnknown === 'timeout' ? 'did not answer in time' : evidence.valuesUnknown === 'unauthorized' ? 'is not readable by this login' : 'failed the lookup'}.`
        : 'Its values were not looked up, so the name and the type are all it has.';
    case 'low-match':
      return `${values?.matched ?? 0} of ${values?.tested ?? 0} checked values were found, and verifying needs ${Math.round(TIER_RULES.verifiedMinRatio * 100)}%.`;
    case 'rival':
      return `${rivalsText(evidence)}, so the map cannot tell which one it points at.`;
    case 'non-id-target':
      // A ClickHouse key leads the sort but is not unique.
      if (evidence.noUniqueKey) {
        return `It points at ${relationship.target.collection}.${relationship.target.path}, which no unique key holds, so a value can name more than one row. Confirm it to use it as a reference.`;
      }
      return `It points at ${relationship.target.collection}.${relationship.target.path}, not _id, and no saved query joins the two.`;
    case 'low-score':
      return `The evidence adds up to ${relationship.score} of 100, and verifying needs ${TIER_RULES.verifiedScore}.`;
    default:
      return null;
  }
}

/**
 * "Many to one. Present in 100% of sampled orders." A SQL line that no Scan has read (`sql`)
 * says its shape only, because no row was sampled.
 */
export function shapeSentence(
  relationship: DatabaseMapRelationship,
  options: { sql?: boolean } = {}
): string | null {
  const evidence = relationship.evidence;
  if (!evidence || evidence.rule) return null;
  const { documents, sampled } = evidence.presence;
  if (options.sql && sampled === 0) {
    return relationship.source.collection === relationship.target.collection
      ? 'Self-reference.'
      : 'Many to one.';
  }
  const share = sampled > 0 ? Math.round((documents / sampled) * 100) : 0;
  const where = `sampled ${relationship.source.collection}`;
  if (relationship.source.collection === relationship.target.collection) {
    return share === 100
      ? `Self-reference. Present in every one of the ${where}.`
      : `Self-reference. Present in ${share}% of ${where}, and the rest have none.`;
  }
  if (evidence.arrayShape) {
    const array = relationship.source.path.includes('.')
      ? relationship.source.path.slice(0, relationship.source.path.indexOf('.'))
      : relationship.source.path;
    return `Many to many. ${array} is an array, ${evidence.arrayShape.median} ${evidence.arrayShape.median === 1 ? 'element' : 'elements'} at the median, ${evidence.arrayShape.max} at most in the sample.`;
  }
  return `Many to one. Present in ${share}% of ${where}.`;
}

/** The singular of a collection name, for a `$lookup`'s `as`: `customers` → `customer`. */
function asName(relationship: DatabaseMapRelationship): string {
  const target = relationship.target.collection;
  if (relationship.evidence?.arrayShape) return target;
  if (relationship.source.collection === target) return 'parent';
  if (target.endsWith('ies')) return `${target.slice(0, -3)}y`;
  if (target.endsWith('s') && !target.endsWith('ss')) return target.slice(0, -1);
  return target;
}

/** The `$lookup` stage that follows the relationship, as the inspector and Copy print it. */
export function lookupStage(relationship: DatabaseMapRelationship): {
  from: string;
  localField: string;
  foreignField: string;
  as: string;
} {
  return {
    from: relationship.target.collection,
    localField: relationship.source.path,
    foreignField: relationship.target.path,
    as: asName(relationship)
  };
}

export function lookupStageText(relationship: DatabaseMapRelationship): string {
  const stage = lookupStage(relationship);
  return [
    '{ $lookup: {',
    `    from: ${stringLiteral(stage.from)},`,
    `    localField: ${stringLiteral(stage.localField)},`,
    `    foreignField: ${stringLiteral(stage.foreignField)},`,
    `    as: ${stringLiteral(stage.as)}`,
    '} }'
  ].join('\n');
}

/** The one sentence an autocomplete suggestion shows about the relationship it follows. */
export function hintSummary(relationship: DatabaseMapRelationship): string {
  const values = relationship.evidence?.values;
  const found = values
    ? `${values.matched} of ${values.tested} sampled ${pluralType(values.valueType)} found in ${relationship.target.collection}.`
    : '';
  if (relationship.verdict === 'confirmed') return `Confirmed. ${found}`.trim();
  if (relationship.evidence?.rule === 'gridfs') return 'Verified: the GridFS convention.';
  if (relationship.tier === 'verified') return `Verified: ${found}`.trim();
  return `Likely. ${whyNotVerified(relationship) ?? found}`.trim();
}
