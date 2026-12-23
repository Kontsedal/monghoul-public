/**
 * The inspector for a selected collection: its size, its references out and in, and what the scan
 * could not learn about it. The Undo for the last dismissal lives here too, on the collection the
 * dismissed relationship came from, because that is where the selection moves after a Dismiss.
 */
import { shownTier, TIER_LABEL } from '@renderer/features/databaseMap/mapModel';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { formatBytes } from '@renderer/utils/formatters';
import type {
  DatabaseMapCollection,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';
import { endLabel, KIND_LABEL, targetLabel } from '@shared/databaseMap/databaseMapText';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { Heading } from './inspectorHeading';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-10 text-foreground-tertiary">{label}</span>
      <span className="text-xs font-medium tabular-nums truncate" title={value}>
        {value}
      </span>
    </div>
  );
}

function ReferenceRow({
  relationship,
  text,
  c
}: {
  relationship: DatabaseMapRelationship;
  text: string;
  c: DatabaseMapBridge;
}) {
  const tier = shownTier(relationship);
  return (
    <button
      type="button"
      className="w-full h-6 flex items-center gap-2 px-1 -mx-1 rounded-md text-left hover:bg-hover"
      onClick={() => c.select({ kind: 'relationship', id: relationship.id })}
      title={text}
    >
      <span className="font-mono text-10 truncate min-w-0">{text}</span>
      <span className="ml-auto text-10 text-foreground-tertiary shrink-0">
        {tier === 'confirmed' ? 'Confirmed' : TIER_LABEL[tier]}
      </span>
    </button>
  );
}

export function CollectionInspector({
  collection,
  c
}: {
  collection: DatabaseMapCollection;
  c: DatabaseMapBridge;
}) {
  const name = collection.name;
  const shown = c.shown;
  const out = shown.filter((r) => r.source.collection === name);
  const incoming = shown.filter(
    (r) => r.target.collection === name && r.source.collection !== name
  );
  const hiddenPossible =
    c.show === 'default'
      ? (c.map?.relationships ?? []).filter(
          (r) =>
            shownTier(r) === 'possible' &&
            (r.source.collection === name || r.target.collection === name)
        ).length
      : 0;
  const undo = c.undo && c.undo.source === name ? c.undo : null;
  const fields = collection.fields.length;
  return (
    <div className="p-3 flex flex-col gap-4" data-testid="map-inspector-collection">
      {undo && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-background p-2">
          <div className="flex-1 text-xs text-foreground-secondary leading-snug">
            <span className="font-mono">{undo.label}</span> dismissed. It stays dismissed on every
            rescan, and Show › Dismissed lists it.
          </div>
          <Button variant="secondary" size="xs" onClick={c.undoDismiss}>
            Undo
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Heading>{KIND_LABEL[collection.kind]}</Heading>
        <div className="font-mono text-xs font-semibold break-all">{name}</div>
      </div>
      <div
        className="grid grid-cols-2 gap-x-3 gap-y-2.5"
        hidden={collection.relation !== undefined}
      >
        <Stat
          label="Documents"
          value={collection.documents !== undefined ? collection.documents.toLocaleString() : '—'}
        />
        <Stat
          label="Average size"
          value={collection.avgSize ? formatBytes(collection.avgSize) : '—'}
        />
        <Stat
          label="Data"
          value={collection.dataSize !== undefined ? formatBytes(collection.dataSize) : '—'}
        />
        <Stat
          label="Indexes"
          value={collection.indexCount !== undefined ? String(collection.indexCount) : '—'}
        />
      </div>
      {collection.status === 'unknown' && (
        <AlertBox variant="warning" title="Its references are unknown">
          {collection.gap ?? 'The scan could not read it.'} What was known before is kept.
        </AlertBox>
      )}
      <div className="flex flex-col">
        <Heading count={out.length}>References</Heading>
        {out.map((r) => (
          <ReferenceRow
            key={r.id}
            relationship={r}
            text={
              r.source.columns
                ? `(${r.source.columns.join(', ')}) → ${endLabel(r.target)}`
                : `${r.source.path} → ${targetLabel(r.target)}`
            }
            c={c}
          />
        ))}
        {out.length === 0 && <div className="text-xs text-foreground-tertiary">None found</div>}
      </div>
      <div className="flex flex-col">
        <Heading count={incoming.length}>Referenced by</Heading>
        {incoming.map((r) => (
          <ReferenceRow key={r.id} relationship={r} text={endLabel(r.source)} c={c} />
        ))}
        {incoming.length === 0 && (
          <div className="text-xs text-foreground-tertiary">None found</div>
        )}
      </div>
      {hiddenPossible > 0 && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-foreground-secondary flex-1">
            {hiddenPossible} possible {hiddenPossible === 1 ? 'reference' : 'references'}, hidden
          </span>
          <Button variant="ghost" size="xs" onClick={() => c.setShow('possible')}>
            Show
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {(out.length > 0 || incoming.length > 0) && c.focus !== name && (
          // The explicit way to narrow the map. A click only selects, so the map never redraws
          // around a collection unless this is asked for.
          <Button variant="secondary" size="xs" onClick={() => c.setFocus(name)}>
            Show only its neighbours
          </Button>
        )}
        <Button variant="secondary" size="xs" onClick={() => c.queryCollection(name)}>
          {collection.relation ? 'Open in a SQL query' : 'Query this collection'}
        </Button>
        {/* Schema and a scan are MongoDB's samples; a PostgreSQL node has its columns. */}
        {!collection.relation && (
          <Button variant="secondary" size="xs" onClick={() => c.openSchema(name)}>
            Schema · {fields} {fields === 1 ? 'field' : 'fields'}
          </Button>
        )}
        {collection.kind !== 'view' && !collection.relation && (
          <Button
            variant="secondary"
            size="xs"
            disabled={c.scanning}
            onClick={() => c.scanCollection(name, collection.status === 'unknown' ? 20 : undefined)}
          >
            {collection.status === 'unknown' ? 'Retry with 20 documents' : 'Scan this collection'}
          </Button>
        )}
      </div>
    </div>
  );
}
