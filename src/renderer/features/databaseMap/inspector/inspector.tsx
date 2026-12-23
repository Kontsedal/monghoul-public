/**
 * The Map view's right column: what is selected, or the scan when nothing is.
 *
 * A relationship shows its tier, why it is not higher, the evidence line by line, its shape, and
 * the `$lookup` that follows it; then the one decision a person can make about it. Each evidence
 * line says how much was looked at, because the map knows a sample and not the collection.
 */

import { isCatalogMap, joinSql } from '@renderer/features/databaseMap/databaseMap.sql';
import { shownTier, TIER_LABEL } from '@renderer/features/databaseMap/mapModel';
import { Button } from '@renderer/primitives/form/button';
import { timeAgo } from '@renderer/utils/formatters';
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import {
  endLabel,
  evidenceLines,
  lookupStage,
  shapeSentence,
  targetLabel,
  whyNotVerified
} from '@shared/databaseMap/databaseMapText';
import {
  MdArrowForward,
  MdCheck,
  MdContentCopy,
  MdRemove,
  MdSmartToy,
  MdWarningAmber
} from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { CollectionInspector } from './inspectorCollection';
import { Heading } from './inspectorHeading';
import { ScanInspector } from './inspectorScan';

function EvidenceIcon({ outcome }: { outcome: 'ok' | 'warn' | 'no' }) {
  if (outcome === 'ok')
    return (
      <MdCheck
        size={12}
        className="shrink-0 mt-px text-foreground-secondary"
        aria-label="Holds"
        role="img"
      />
    );
  if (outcome === 'warn')
    return (
      <MdWarningAmber
        size={12}
        className="shrink-0 mt-px text-warning"
        aria-label="Partly"
        role="img"
      />
    );
  return (
    <MdRemove
      size={12}
      className="shrink-0 mt-px text-foreground-tertiary"
      aria-label="Not found"
      role="img"
    />
  );
}

function scoreText(relationship: DatabaseMapRelationship): string {
  const tier = shownTier(relationship);
  if (tier === 'confirmed' || tier === 'dismissed') {
    return `measured: ${TIER_LABEL[relationship.tier]}, score ${relationship.score}`;
  }
  return `score ${relationship.score} of 100`;
}

/** Who gave the verdict, as the inspector says it: "you", or the assistant by its own name. */
function decidedBy(relationship: DatabaseMapRelationship): string {
  return relationship.verdictOrigin === 'mcp'
    ? `${relationship.mcpClient ?? 'an assistant'} over MCP`
    : 'you';
}

function Decision({
  relationship,
  c
}: {
  relationship: DatabaseMapRelationship;
  c: DatabaseMapBridge;
}) {
  const tier = shownTier(relationship);
  const id = relationship.id;
  if (tier === 'dismissed') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-foreground-tertiary flex-1">
          Dismissed by {decidedBy(relationship)}. It stays hidden on every rescan.
        </span>
        <Button variant="secondary" size="xs" onClick={() => c.clearVerdict(id)}>
          Restore
        </Button>
      </div>
    );
  }
  if (relationship.origin === 'user') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-foreground-tertiary flex-1">
          Added by you. Kept on every rescan.
        </span>
        <Button variant="ghost" size="xs" onClick={() => c.removeRelationship(id)}>
          Remove
        </Button>
      </div>
    );
  }
  if (tier === 'confirmed') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-foreground-tertiary flex-1">
          Confirmed by {decidedBy(relationship)}. Kept on every rescan.
        </span>
        <Button variant="ghost" size="xs" onClick={() => c.clearVerdict(id)}>
          Undo
        </Button>
      </div>
    );
  }
  if (relationship.origin === 'mcp') {
    return (
      <div className="flex flex-col gap-2">
        <span className="text-xs text-foreground-tertiary">
          An assistant&apos;s relationship counts as Likely until you confirm it. The call that
          added it is listed in AI activity.
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => c.confirm(id)}
            data-testid="map-confirm"
          >
            Confirm
          </Button>
          <Button variant="ghost" size="xs" onClick={() => c.removeRelationship(id)}>
            Remove
          </Button>
          <Button variant="ghost" size="xs" className="ml-auto" onClick={c.openAiActivity}>
            Open AI activity
          </Button>
        </div>
      </div>
    );
  }
  if (tier === 'verified') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-foreground-tertiary flex-1">Not a reference?</span>
        <Button variant="ghost" size="xs" onClick={() => c.dismiss(id)}>
          Dismiss
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-foreground-secondary flex-1">Is this a real reference?</span>
      <Button variant="secondary" size="xs" onClick={() => c.confirm(id)} data-testid="map-confirm">
        Confirm
      </Button>
      <Button variant="ghost" size="xs" onClick={() => c.dismiss(id)}>
        Dismiss
      </Button>
    </div>
  );
}

function RelationshipInspector({
  relationship,
  c
}: {
  relationship: DatabaseMapRelationship;
  c: DatabaseMapBridge;
}) {
  const tier = shownTier(relationship);
  const why = tier !== 'verified' && tier !== 'confirmed' ? whyNotVerified(relationship) : null;
  const checkedAt = relationship.evidence?.values?.checkedAt;
  const targetSchema = c.map?.collections.find(
    (col) => col.name === relationship.target.collection
  )?.schema;
  const stage = lookupStage(relationship);

  // A declared foreign key: no evidence, no verdict, a SQL join. Every line of a
  // catalog map is a SQL join, a Likely one too.
  const declared = relationship.origin === 'catalog';
  const catalog = isCatalogMap(c.map);
  const shape = shapeSentence(relationship, { sql: catalog });
  const join = catalog ? joinSql(c.map, relationship) : null;
  return (
    <div className="p-3 flex flex-col gap-4" data-testid="map-inspector-relationship">
      <div className="flex flex-col gap-1.5">
        <Heading>Relationship</Heading>
        <div className="font-mono text-xs font-semibold break-all">
          {endLabel(relationship.source)}
        </div>
        <div className="flex items-center gap-1 font-mono text-xs font-semibold break-all">
          <MdArrowForward
            size={12}
            className="shrink-0 text-foreground-tertiary"
            aria-hidden="true"
          />
          <span>{endLabel(relationship.target)}</span>
        </div>
        <div className="flex items-baseline gap-2 pt-1">
          <span className="text-xs font-medium">
            {tier === 'confirmed' ? `Confirmed by ${decidedBy(relationship)}` : TIER_LABEL[tier]}
          </span>
          <span className="text-10 font-mono tabular-nums text-foreground-tertiary">
            {scoreText(relationship)}
          </span>
        </div>
        {relationship.origin === 'mcp' && (
          <div className="flex items-center gap-1.5 text-xs text-foreground-secondary">
            <MdSmartToy size={12} role="img" aria-label="Added by an AI client over MCP" />
            <span>Added by {relationship.mcpClient ?? 'an assistant'} over MCP</span>
          </div>
        )}
        {relationship.note && (
          <div className="text-xs text-foreground-secondary">&ldquo;{relationship.note}&rdquo;</div>
        )}
        {why && (
          <div className="text-xs text-foreground-secondary leading-relaxed">
            Why {TIER_LABEL[tier].toLowerCase()}: {why.charAt(0).toLowerCase()}
            {why.slice(1)}
          </div>
        )}
        {(checkedAt || targetSchema) && (
          <div className="text-10 text-foreground-tertiary">
            {checkedAt
              ? `Values checked ${timeAgo(Date.parse(checkedAt), 'coarse')}`
              : 'Values not checked'}
            {targetSchema &&
              ` · ${relationship.target.collection} schema from ${new Date(targetSchema.analyzedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <Heading>Evidence</Heading>
        {declared && (
          <div className="flex items-start gap-1.5 text-xs leading-snug">
            <EvidenceIcon outcome="ok" />
            <span>The database declares this foreign key, so every value has its row.</span>
          </div>
        )}
        {!declared &&
          evidenceLines(relationship, { sql: catalog }).map((line) => (
            <div key={line.text} className="flex items-start gap-1.5 text-xs leading-snug">
              <EvidenceIcon outcome={line.outcome} />
              <span
                className={line.outcome === 'no' ? 'text-foreground-tertiary' : 'text-foreground'}
              >
                {line.text}
              </span>
            </div>
          ))}
      </div>

      {shape && (
        <div className="flex flex-col gap-1">
          <Heading>Shape</Heading>
          <div className="text-xs text-foreground-secondary leading-relaxed">{shape}</div>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <Heading>{join ? 'As a join' : 'As a pipeline stage'}</Heading>
        <pre className="m-0 p-2 rounded-md border border-border bg-background font-mono text-10 leading-relaxed overflow-x-auto">
          {join ??
            `{ $lookup: {\n    from: '${stage.from}',\n    localField: '${stage.localField}',\n    foreignField: '${stage.foreignField}',\n    as: '${stage.as}'\n} }`}
        </pre>
      </div>

      <div className="flex flex-col gap-3">
        {!declared && <Decision relationship={relationship} c={c} />}
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => c.openLookupInQueryTab(relationship.id)}
          >
            {join ? 'Open in a SQL query' : 'Open in query tab'}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => c.copyLookup(relationship.id)}
            title={
              join
                ? `Copy the join of ${relationship.target.collection}`
                : `Copy the $lookup from ${targetLabel(relationship.target)}`
            }
          >
            <MdContentCopy size={13} />
            <span>Copy</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Inspector({ c }: { c: DatabaseMapBridge }) {
  if (c.selectedRelationship)
    return <RelationshipInspector relationship={c.selectedRelationship} c={c} />;
  if (c.selection?.kind === 'collection') {
    const collection = c.selectedCollection;
    if (collection) return <CollectionInspector collection={collection} c={c} />;
  }
  return <ScanInspector c={c} />;
}
