/**
 * The Database Map's three text exports, each with every field of every collection and the
 * relationships the map shows by default:
 * - Mermaid `erDiagram`: Mermaid allows only word characters in types and attribute names, so `T[]`
 *   becomes `T_array`, dots become `_`, and the real path goes in the comment.
 * - A Markdown data dictionary: a section per collection with a field table and references both
 *   ways.
 * - References as JSON: relationships with tier, verdict and `$lookup` stage.
 */
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';
import { lookupStage, targetLabel } from '@shared/databaseMap/databaseMapText';
import { shownTier } from '../mapModel';

const word = (text: string) => text.replace(/[^A-Za-z0-9_]/g, '_');
const mermaidType = (type: string) => word(type.replace(/\[\]$/, '_array'));

function entity(name: string): string {
  const id = word(name);
  return id === name ? name : `${id}["${name.replace(/"/g, "'")}"]`;
}

/** The collections a set of relationships touches, in the map's order. */
function touched(map: DatabaseMap, relationships: readonly DatabaseMapRelationship[]) {
  const names = new Set(relationships.flatMap((r) => [r.source.collection, r.target.collection]));
  return map.collections.filter((c) => names.has(c.name));
}

export function mermaidErDiagram(
  map: DatabaseMap,
  relationships: readonly DatabaseMapRelationship[],
  options: { allCollections?: boolean } = {}
): string {
  const collections = options.allCollections ? map.collections : touched(map, relationships);
  const keys = new Set(relationships.map((r) => `${r.source.collection}\u0000${r.source.path}`));
  const lines = ['erDiagram'];
  for (const collection of collections) {
    lines.push(`  ${entity(collection.name)} {`);
    for (const field of collection.fields) {
      const marks = [
        field.path === '_id' ? 'PK' : '',
        keys.has(`${collection.name}\u0000${field.path}`) ? 'FK' : ''
      ].filter(Boolean);
      const comment = field.path.includes('.') || field.optional;
      lines.push(
        `    ${mermaidType(field.type)} ${word(field.path)}${marks.length ? ` ${marks.join(', ')}` : ''}${
          comment ? ` "${field.path}${field.optional ? ', optional' : ''}"` : ''
        }`
      );
    }
    lines.push('  }');
  }
  for (const r of relationships) {
    const tier = shownTier(r);
    const line = tier === 'verified' || tier === 'confirmed' ? '--' : '..';
    const many = r.evidence?.arrayShape ? 'o{' : '||';
    lines.push(
      `  ${word(r.source.collection)} }o${line}${many} ${word(r.target.collection)} : "${r.source.path}"`
    );
  }
  return `${lines.join('\n')}\n`;
}

function bytes(n: number | undefined): string {
  if (n === undefined) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const cell = (text: string) => text.replace(/\|/g, '\\|');

function referencesOf(collection: DatabaseMapCollection, rels: readonly DatabaseMapRelationship[]) {
  const out = rels.filter((r) => r.source.collection === collection.name);
  const incoming = rels.filter(
    (r) => r.target.collection === collection.name && r.source.collection !== collection.name
  );
  return { out, incoming };
}

export function markdownDataDictionary(
  map: DatabaseMap,
  relationships: readonly DatabaseMapRelationship[],
  context: { connectionName: string; now: Date }
): string {
  const lines: string[] = [`# ${map.dbName}: data dictionary`, ''];
  lines.push(
    `${map.collections.length} collections on ${context.connectionName}. ${
      map.scannedAt
        ? `Fields and references from the Database Map scan of ${map.scannedAt.slice(0, 10)}`
        : 'Fields from the stored schemas; no Database Map scan yet'
    }, written ${context.now.toISOString().slice(0, 10)}. Types and references come from a sample of each collection.`,
    ''
  );
  for (const collection of map.collections) {
    lines.push(`## ${collection.name}`, '');
    const facts = [
      collection.kind !== 'collection' ? collection.kind : null,
      collection.documents !== undefined
        ? `${collection.documents.toLocaleString('en-US')} documents`
        : null,
      collection.avgSize !== undefined ? `${bytes(collection.avgSize)} average` : null,
      collection.indexCount !== undefined ? `${collection.indexCount} indexes` : null,
      collection.schema ? `schema from ${collection.schema.sampleSize} sampled documents` : null
    ].filter(Boolean);
    if (facts.length) lines.push(facts.join(' · '), '');
    const { out, incoming } = referencesOf(collection, relationships);
    if (collection.fields.length > 0) {
      lines.push('| Field | Type | Optional | References |', '|---|---|---|---|');
      for (const field of collection.fields) {
        const ref = out.find((r) => r.source.path === field.path);
        lines.push(
          `| \`${cell(field.path)}\` | ${cell(field.type)} | ${field.optional ? 'yes' : ''} | ${
            ref ? `${cell(targetLabel(ref.target))} (${shownTier(ref)})` : ''
          } |`
        );
      }
      lines.push('');
    } else {
      lines.push('No schema yet.', '');
    }
    if (incoming.length > 0) {
      lines.push('Referenced by:', '');
      for (const r of incoming) {
        lines.push(`- \`${r.source.collection}.${r.source.path}\` (${shownTier(r)})`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export function referencesJson(
  map: DatabaseMap,
  relationships: readonly DatabaseMapRelationship[]
): string {
  return `${JSON.stringify(
    {
      database: map.dbName,
      ...(map.scannedAt ? { scannedAt: map.scannedAt } : {}),
      relationships: relationships.map((r) => ({
        from: `${r.source.collection}.${r.source.path}`,
        to: `${r.target.collection}.${r.target.path}`,
        tier: r.tier,
        shown: shownTier(r),
        score: r.score,
        verdict: r.verdict,
        origin: r.origin,
        ...(r.evidence?.values
          ? { checked: { tested: r.evidence.values.tested, matched: r.evidence.values.matched } }
          : {}),
        lookup: lookupStage(r)
      }))
    },
    null,
    2
  )}\n`;
}

/** A file name for an export: `shop-map-2026-09-29`. */
export function exportName(dbName: string, what: string, now: Date): string {
  return `${word(dbName)}-${what}-${now.toISOString().slice(0, 10)}`;
}
