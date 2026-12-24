/**
 * The Collections view: every collection as one row with its size, its schema's width, its
 * references both ways and how much of it the scan read; and, beside the table, the selected
 * collection's fields with their types.
 *
 * A row is one button, so the whole row is one target and one tab stop. The table scrolls sideways
 * inside its region at a narrow width rather than squeezing a column to nothing: every number here
 * is reachable at every width, which is the rule `layout:check` holds.
 */
import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import { formatBytes } from '@renderer/utils/formatters';
import type { DatabaseMapCollection } from '@shared/databaseMap/databaseMap';
import { KIND_LABEL } from '@shared/databaseMap/databaseMapText';
import type { DatabaseMapBridge } from './databaseMap.bridge';
import { Heading } from './inspector/inspectorHeading';
import { typeColor } from './typeColor';

const COLUMNS =
  'grid-cols-[minmax(9rem,1.6fr)_repeat(3,minmax(4.5rem,1fr))_repeat(2,minmax(4rem,0.8fr))_repeat(4,minmax(3.5rem,0.7fr))_minmax(4rem,0.8fr)]';

const HEADERS = [
  'Collection',
  'Documents',
  'Avg size',
  'Data',
  'Indexes',
  'Index size',
  'Fields',
  'References',
  'Referenced by',
  'Findings',
  'Sampled'
];

const dash = (
  value: number | undefined,
  format: (n: number) => string = (n) => n.toLocaleString()
) => (value === undefined ? '—' : format(value));

function sampled(collection: DatabaseMapCollection): string {
  if (collection.kind === 'view') return 'view';
  // A PostgreSQL node comes from the catalog, with no sample.
  if (collection.relation) return 'catalog';
  if (collection.status === 'unknown') return 'unknown';
  if (collection.sampled === undefined) return '—';
  if (collection.documents !== undefined && collection.sampled >= collection.documents) {
    return `all ${collection.documents.toLocaleString()}`;
  }
  return collection.sampled.toLocaleString();
}

function FieldsPanel({
  collection,
  c
}: {
  collection: DatabaseMapCollection;
  c: DatabaseMapBridge;
}) {
  return (
    <aside
      aria-label="Fields"
      className={cn(
        'shrink-0 min-h-0 overflow-y-auto bg-background-secondary p-3 flex flex-col gap-3',
        // Below the map's floor the panel goes under the table: beside it, 288px would leave
        // the table nothing.
        c.isNarrow ? 'w-full max-h-[50%] border-t border-border' : 'w-72 border-l border-border'
      )}
    >
      <div className="flex flex-col gap-1">
        <Heading>{KIND_LABEL[collection.kind]}</Heading>
        <div className="font-mono text-xs font-semibold break-all">{collection.name}</div>
        <div className="text-xs text-foreground-tertiary">
          {collection.relation
            ? `${collection.fields.length} columns, from the catalog`
            : collection.schema
              ? `${collection.fields.length} fields in ${collection.schema.sampleSize.toLocaleString()} sampled documents`
              : 'No schema yet. A scan adds one.'}
        </div>
      </div>
      {collection.fields.length > 0 && (
        <div className="flex flex-col">
          <div className="flex justify-between pb-1 text-10 font-mono uppercase text-foreground-tertiary">
            <span className="font-semibold">Field</span>
            <span>Type</span>
          </div>
          {collection.fields.map((field) => (
            <div key={field.path} className="h-5 flex items-center gap-2 text-10 font-mono">
              <span
                className="truncate min-w-0"
                style={{ paddingLeft: field.depth * 12 }}
                title={field.path}
              >
                {field.depth > 0 ? field.path.split('.').slice(field.depth).join('.') : field.path}
                {field.optional && <span className="text-foreground-tertiary">?</span>}
              </span>
              <span className="ml-auto shrink-0" style={{ color: typeColor(field.type) }}>
                {field.type}
              </span>
            </div>
          ))}
        </div>
      )}
      <div>
        <Button
          variant="secondary"
          size="xs"
          onClick={() => {
            c.setView('map');
            c.select({ kind: 'collection', name: collection.name });
          }}
        >
          Show on map
        </Button>
      </div>
    </aside>
  );
}

export function CollectionsView({ c }: { c: DatabaseMapBridge }) {
  const collections = c.map?.collections ?? [];
  const needle = c.railFilter.trim().toLowerCase();
  const rows = collections
    .filter((col) => !needle || col.name.toLowerCase().includes(needle))
    .sort((a, b) => (b.dataSize ?? 0) - (a.dataSize ?? 0) || a.name.localeCompare(b.name));
  const findingCount = (name: string) =>
    (c.map?.findings ?? []).filter((f) => f.collection === name && !f.hidden).length;
  const selectedName = c.selection?.kind === 'collection' ? c.selection.name : null;
  const selected = c.selectedCollection;
  return (
    <div
      className={cn('flex-1 min-h-0 flex', c.isNarrow && 'flex-col')}
      data-testid="map-collections"
    >
      <main aria-label="Collections" className="flex-1 min-w-0 min-h-0 overflow-auto">
        <div className="min-w-[56rem]">
          <div
            className={cn(
              'grid gap-x-2 px-3 h-7 items-center sticky top-0 bg-background border-b border-border text-10 font-mono uppercase text-foreground-tertiary',
              COLUMNS
            )}
          >
            {HEADERS.map((header, i) => (
              <span key={header} className={cn('truncate', i > 0 && 'text-right')} title={header}>
                {header}
              </span>
            ))}
          </div>
          {rows.map((collection) => {
            const out = c.shown.filter((r) => r.source.collection === collection.name).length;
            const incoming = c.shown.filter(
              (r) =>
                r.target.collection === collection.name && r.source.collection !== collection.name
            ).length;
            const found = findingCount(collection.name);
            return (
              <button
                key={collection.name}
                type="button"
                className={cn(
                  'w-full grid gap-x-2 px-3 h-7 items-center text-11 tabular-nums text-left border-b border-border hover:bg-hover',
                  COLUMNS,
                  selectedName === collection.name && 'bg-selection'
                )}
                onClick={() => c.select({ kind: 'collection', name: collection.name })}
                aria-pressed={selectedName === collection.name}
              >
                <span className="font-mono truncate" title={collection.name}>
                  {collection.name}
                </span>
                <span className="text-right">{dash(collection.documents)}</span>
                <span className="text-right">{dash(collection.avgSize, formatBytes)}</span>
                <span className="text-right">{dash(collection.dataSize, formatBytes)}</span>
                <span className="text-right">{dash(collection.indexCount)}</span>
                <span className="text-right">{dash(collection.indexSize, formatBytes)}</span>
                <span className="text-right">{collection.fields.length || '—'}</span>
                <span className={cn('text-right', out === 0 && 'text-foreground-tertiary')}>
                  {out || '—'}
                </span>
                <span className={cn('text-right', incoming === 0 && 'text-foreground-tertiary')}>
                  {incoming || '—'}
                </span>
                <span className={cn('text-right', found === 0 && 'text-foreground-tertiary')}>
                  {found || '—'}
                </span>
                <span className="text-right text-foreground-secondary">{sampled(collection)}</span>
              </button>
            );
          })}
        </div>
      </main>
      {selected && <FieldsPanel collection={selected} c={c} />}
    </div>
  );
}
