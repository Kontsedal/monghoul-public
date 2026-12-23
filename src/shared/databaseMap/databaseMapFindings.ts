/**
 * The Findings view's words. The tab and the MCP tool `mongodb_map_findings` both read them, so
 * a user and an assistant are told the same thing.
 *
 * A finding is an observation from a sample. Each sentence says how much was looked at, and none
 * claims more than the sample shows.
 */

import type { DatabaseMapFinding, FindingGroup, FindingKind } from './databaseMap';

/** Every kind, in the order the view lists them inside a group. */
export const FINDING_KINDS: readonly FindingKind[] = [
  'no-index',
  'foreign-key-no-index',
  'no-primary-key',
  'type-mismatch',
  'no-sorting-key',
  'skip-index-on-key',
  'mixed-types',
  'string-object-id',
  'unmatched',
  'case-variants',
  'large-documents',
  'large-arrays',
  'unused-index',
  'new-collection',
  'new-field',
  'new-type'
];

export const FINDING_GROUP: Record<FindingKind, FindingGroup> = {
  'no-index': 'attention',
  'foreign-key-no-index': 'attention',
  'no-primary-key': 'attention',
  'type-mismatch': 'attention',
  'no-sorting-key': 'attention',
  'skip-index-on-key': 'info',
  'mixed-types': 'attention',
  'string-object-id': 'attention',
  unmatched: 'info',
  'case-variants': 'info',
  'large-documents': 'info',
  'large-arrays': 'info',
  'unused-index': 'info',
  'new-collection': 'newly-seen',
  'new-field': 'newly-seen',
  'new-type': 'newly-seen'
};

export const FINDING_GROUP_LABEL: Record<FindingGroup, string> = {
  attention: 'Needs attention',
  info: 'Worth knowing',
  'newly-seen': 'Newly seen since the last scan'
};

export const FINDING_KIND_LABEL: Record<FindingKind, string> = {
  'no-index': 'Reference without an index',
  'foreign-key-no-index': 'Foreign key without an index',
  'no-primary-key': 'Table without a primary key',
  'type-mismatch': 'Foreign key between types',
  'no-sorting-key': 'Table with no sorting key',
  'skip-index-on-key': 'Skip index on the key',
  'mixed-types': 'Mixed types',
  'string-object-id': 'ObjectId stored as a string',
  unmatched: 'Unmatched reference',
  'case-variants': 'Names that differ only by case',
  'large-documents': 'Large documents',
  'large-arrays': 'Large arrays',
  'unused-index': 'Index not used',
  'new-collection': 'New collection',
  'new-field': 'Newly seen field',
  'new-type': 'Newly seen type'
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "21 Sep": the day of an earlier scan, as the newly-seen group names it. */
export function scanDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** What the finding is about, as the view prints it after the title. */
export function findingSubject(finding: DatabaseMapFinding): string {
  const field = finding.path ? `${finding.collection}.${finding.path}` : finding.collection;
  switch (finding.kind) {
    case 'no-index':
    case 'unmatched':
      return `${field} → ${finding.target}`;
    case 'case-variants':
      return `${field} · ${finding.variants
        .slice(1)
        .map((v) => v.path.slice(v.path.lastIndexOf('.') + 1))
        .join(' · ')}`;
    case 'unused-index':
    case 'skip-index-on-key':
      return `${finding.collection} · ${finding.index}`;
    case 'foreign-key-no-index':
    case 'type-mismatch':
      return `${finding.collection} (${
        finding.kind === 'type-mismatch'
          ? finding.pairs.map((pair) => pair.column).join(', ')
          : finding.columns.join(', ')
      }) → ${finding.target}`;
    default:
      return field;
  }
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function leaf(path: string): string {
  return path.slice(path.lastIndexOf('.') + 1);
}

/** The finding's sentences. `now` is for the age of an index's counters. */
export function findingText(finding: DatabaseMapFinding, now: number = Date.now()): string {
  switch (finding.kind) {
    case 'foreign-key-no-index':
      return `No index leads with ${finding.columns.join(', ')}, so a delete or a key change in ${finding.target} reads all of ${finding.collection} to check this foreign key, and a join on these columns has to scan it.`;
    case 'no-primary-key':
      return `${finding.collection} has no primary key, so a row has no identity the database keeps unique, and a tool cannot change one row safely.`;
    case 'no-sorting-key':
      return `${finding.collection} is a MergeTree table with an empty sorting key (ORDER BY tuple()), so no condition skips its data: each read reads all of it.`;
    case 'skip-index-on-key':
      return `The skip index ${finding.index} is on ${finding.column}, which leads the primary key, so it skips no granule the key does not, and each insert builds it.`;
    case 'type-mismatch':
      return `${finding.pairs
        .map(
          (pair) => `${pair.column} is ${pair.type} and ${pair.targetColumn} is ${pair.targetType}`
        )
        .join(
          '; '
        )}. A join compares them through a cast, which can keep an index from being used.`;
    case 'no-index':
      return `Nothing indexes ${finding.collection}.${finding.path}, so a $lookup from ${finding.target} into ${finding.collection}, or a filter on ${finding.path}, has to scan ${finding.collection}. Explain on your own query shows whether it does.`;
    case 'mixed-types': {
      const [first, ...rest] = Object.entries(finding.types).sort((a, b) => b[1] - a[1]);
      if (!first) return '';
      const lead = `${first[0]} in ${first[1]} of ${finding.sampled} sampled ${finding.collection}`;
      const others = rest.map(([type, count]) => `${type} in ${count}`).join(', ');
      return `${others ? `${lead}, ${others}` : lead}. A match on one type misses the others, and a sort orders each type apart.`;
    }
    case 'string-object-id':
      return `${finding.strings} of ${finding.sampled} sampled documents hold a 24-character hex string here.${
        finding.target
          ? ` A $lookup on ${finding.target}._id will not match them.`
          : ' A $lookup on an ObjectId field will not match them.'
      }`;
    case 'unmatched': {
      const missing = finding.tested - finding.matched;
      return `${missing} of ${finding.tested} checked values ${missing === 1 ? 'has' : 'have'} no match in ${finding.target}. The documents may have been deleted. Only ${finding.tested} values were checked, not the collection.`;
    }
    case 'case-variants': {
      const [most, ...rest] = finding.variants;
      if (!most) return '';
      const others = rest
        .map((v) => `${leaf(v.path)} is in ${v.documents} of ${finding.sampled} sampled documents`)
        .join(', ');
      return `${others}, ${leaf(most.path)} in ${most.documents}. A query on one name misses the other.`;
    }
    case 'large-documents':
      return `The largest of ${finding.sampled} sampled documents is ${megabytes(finding.largest)}. The limit is 16 MB.`;
    case 'large-arrays':
      return `Up to ${finding.max} elements in the sample, ${finding.median} at the median. An observation, not proof that it grows without bound.`;
    case 'unused-index': {
      const days = Math.max(0, Math.floor((now - Date.parse(finding.since)) / 86_400_000));
      return `No operation used it on the member the scan read, in the ${days} days since that member started counting. Other members keep their own counts.`;
    }
    case 'new-collection':
      return `${
        finding.documents !== undefined
          ? `${finding.documents.toLocaleString('en-US')} documents. `
          : ''
      }It was not there at the scan on ${scanDay(finding.baseline)}.`;
    case 'new-field':
      return `In ${finding.documents} of ${finding.sampled} sampled ${finding.collection}. None of the ${finding.baselineSampled} sampled on ${scanDay(finding.baseline)} had it.`;
    case 'new-type':
      return `${finding.type} in ${finding.documents} of ${finding.sampled} sampled ${finding.collection}. On ${scanDay(finding.baseline)} the sample held ${
        finding.baselineTypes.length > 0
          ? `only ${finding.baselineTypes.join(' and ')} values`
          : 'no value'
      } here.`;
  }
}
