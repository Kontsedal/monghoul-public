/**
 * The inspector when nothing is selected: the scan. While one runs, the band under the toolbar
 * shows its progress (`scanProgress.tsx`), and this shows the detail: what it does now, what it
 * found, its budget and its gaps. After it ends, what it found and what it could not learn, with
 * a way to try the gaps again.
 *
 * A gap is said as a gap: a collection that did not answer is unknown, never "no references".
 * A collection with more fields that could be references than the scan checks is read, and says
 * how many it has and which it checked.
 */

import { isCatalogMap, mapEngine } from '@renderer/features/databaseMap/databaseMap.sql';
import { Button } from '@renderer/primitives/form/button';
import { timeAgo } from '@renderer/utils/formatters';
import { type DatabaseMapScan, SCAN_LIMITS, type ScanGap } from '@shared/databaseMap/databaseMap';
import { MdDeleteOutline } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { describeNow, scanTiming } from '../scan/scanProgress';
import { Heading } from './inspectorHeading';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2 text-xs">
      <span className="text-foreground-secondary flex-1">{label}</span>
      <span className="font-mono tabular-nums">{value}</span>
    </div>
  );
}

function GapRow({ gap, c }: { gap: ScanGap; c: DatabaseMapBridge }) {
  const collection = gap.collection;
  const title =
    gap.kind === 'deadline'
      ? 'The scan stopped at its time limit'
      : gap.kind === 'unauthorized' && gap.command === 'listIndexes'
        ? `${collection ?? 'A collection'}: its indexes were not read`
        : gap.kind === 'fields'
          ? `${collection ?? 'A collection'}: not every field was checked`
          : `${collection ?? 'A collection'} is unknown`;
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-medium">{title}</div>
      <div className="text-xs text-foreground-secondary leading-snug">{gap.message}</div>
      {collection && gap.kind === 'timeout' && !c.scanning && (
        <div>
          <Button variant="secondary" size="xs" onClick={() => c.scanCollection(collection, 20)}>
            Retry with 20 documents
          </Button>
        </div>
      )}
    </div>
  );
}

function Running({ scan, c }: { scan: DatabaseMapScan; c: DatabaseMapBridge }) {
  const { collectionsDone, collectionsTotal } = scan.progress;
  const { elapsed, left } = scanTiming(scan);
  const now = describeNow(scan);
  const found = scan.found.verified + scan.found.likely;
  const slowest = scan.budget.slowest;
  // A PostgreSQL Scan checks lines, and a stopped one starts again from the first.
  const catalog = isCatalogMap(c.map);
  return (
    <div className="p-3 flex flex-col gap-4" data-testid="map-inspector-scan">
      <div className="flex flex-col gap-1.5">
        <Heading>Scan</Heading>
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-medium">
            {collectionsDone} of {collectionsTotal} {catalog ? 'lines' : 'collections'}
          </span>
          <span className="ml-auto text-10 font-mono tabular-nums text-foreground-tertiary">
            {elapsed} s{left !== null ? ` · about ${left} s left` : ''}
          </span>
        </div>
      </div>
      {now && (
        <div className="flex flex-col gap-1">
          <Heading>Now</Heading>
          <div className="text-xs text-foreground-secondary break-words">{now}</div>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Heading>Found so far</Heading>
        <div className="text-xs text-foreground-secondary">
          {found === 0
            ? 'No references yet.'
            : `${found} ${found === 1 ? 'reference' : 'references'}: ${scan.found.verified} verified, ${scan.found.likely} likely. They are on the map already.`}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Heading>Budget</Heading>
        <Row
          label="Values checked"
          value={`${scan.budget.valuesChecked.toLocaleString()} of ${scan.budget.valuesBudget.toLocaleString()}`}
        />
        <Row label="Commands sent" value={scan.budget.commands.toLocaleString()} />
        {slowest && (
          <Row
            label="Slowest command"
            value={`${(slowest.ms / 1000).toFixed(1)} s · ${slowest.collection}`}
          />
        )}
      </div>
      {scan.gaps.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading count={scan.gaps.length}>Gaps</Heading>
          {scan.gaps.map((gap) => (
            <GapRow
              key={`${gap.collection ?? ''}:${gap.kind}:${gap.command ?? ''}`}
              gap={gap}
              c={c}
            />
          ))}
        </div>
      )}
      <div className="text-xs text-foreground-tertiary leading-snug">
        {catalog
          ? 'Stop keeps every line already checked. Closing this tab stops the scan the same way.'
          : 'Stop keeps everything already found, and the button then reads Resume scan. Closing this tab stops the scan the same way.'}
      </div>
    </div>
  );
}

function Ended({ scan, c }: { scan: DatabaseMapScan; c: DatabaseMapBridge }) {
  if (isCatalogMap(c.map)) return <CatalogRead scan={scan} c={c} />;
  const collections = scan.progress.collectionsTotal;
  const took = scan.finishedAt ? Math.max(0, Math.round(scan.elapsedMs / 1000)) : null;
  const status =
    scan.status === 'stopped'
      ? scan.remaining > 0
        ? `Stopped, ${scan.remaining} ${scan.remaining === 1 ? 'collection' : 'collections'} to go`
        : 'Stopped'
      : scan.gaps.length > 0
        ? `Finished, with ${scan.gaps.length} ${scan.gaps.length === 1 ? 'gap' : 'gaps'}`
        : 'Finished';
  return (
    <div className="p-3 flex flex-col gap-4" data-testid="map-inspector-scan">
      <div className="flex flex-col gap-1">
        <Heading>Last scan</Heading>
        <div className="text-xs font-medium">{status}</div>
        <div className="text-10 font-mono tabular-nums text-foreground-tertiary">
          {collections} collections{took !== null ? ` · ${took} s` : ''}
          {scan.finishedAt ? ` · ${timeAgo(Date.parse(scan.finishedAt), 'coarse')}` : ''}
        </div>
      </div>
      {scan.gaps.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading count={scan.gaps.length}>Gaps</Heading>
          {scan.gaps.map((gap) => (
            <GapRow
              key={`${gap.collection ?? ''}:${gap.kind}:${gap.command ?? ''}`}
              gap={gap}
              c={c}
            />
          ))}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Heading>Found</Heading>
        <Row
          label="References"
          value={`${scan.found.verified} verified, ${scan.found.likely} likely`}
        />
        <Row
          label="Values checked"
          value={`${scan.budget.valuesChecked.toLocaleString()} of ${SCAN_LIMITS.valuesPerScan.toLocaleString()}`}
        />
      </div>
      <div className="text-xs text-foreground-tertiary leading-snug">
        Select a collection, or a field on the map, to see its references and the evidence behind
        them.
      </div>
      {/* The way back to a first scan: a stopped scan only offers Resume, and the first-run
          screen is the one place its settings show. The dialog says what goes and what stays. */}
      <div className="pt-3 border-t border-border">
        <Button variant="ghost" size="xs" onClick={c.openDeleteMap} data-testid="map-delete">
          <MdDeleteOutline size={13} />
          <span>Delete map…</span>
        </Button>
      </div>
    </div>
  );
}

/** A SQL map's read of its catalog: what it read, and its gaps. */
function CatalogRead({ scan, c }: { scan: DatabaseMapScan; c: DatabaseMapBridge }) {
  const relations = scan.progress.collectionsTotal;
  // ClickHouse has no foreign keys, so its map counts tables and its Likely lines.
  const clickhouse = mapEngine(c.map) === 'clickhouse';
  // ClickHouse and SQLite count tables; PostgreSQL relations of its schemas.
  const noun = mapEngine(c.map) === 'postgresql' ? 'relation' : 'table';
  const keys = c.map?.relationships.filter((line) => line.origin === 'catalog').length ?? 0;
  return (
    <div className="p-3 flex flex-col gap-4" data-testid="map-inspector-scan">
      <div className="flex flex-col gap-1">
        <Heading>Catalog</Heading>
        <div className="text-xs font-medium">
          {scan.gaps.length > 0
            ? `Read, with ${scan.gaps.length} ${scan.gaps.length === 1 ? 'gap' : 'gaps'}`
            : 'Read'}
        </div>
        <div className="text-10 font-mono tabular-nums text-foreground-tertiary">
          {relations} {relations === 1 ? noun : `${noun}s`}
          {scan.finishedAt ? ` · ${timeAgo(Date.parse(scan.finishedAt), 'coarse')}` : ''}
        </div>
        {/* How the session's last Scan ended, when it did not finish. */}
        {scan.status === 'stopped' && (
          <div className="text-xs text-foreground-secondary" data-testid="map-scan-ended">
            The last Scan stopped before it checked every line.
          </div>
        )}
        {scan.status === 'failed' && (
          <div className="text-xs text-error" data-testid="map-scan-ended">
            The last Scan failed{scan.error ? `: ${scan.error.message}` : '.'}
          </div>
        )}
      </div>
      {scan.gaps.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading count={scan.gaps.length}>Gaps</Heading>
          {scan.gaps.map((gap) => (
            <GapRow key={`${gap.collection ?? ''}:${gap.kind}:${gap.message}`} gap={gap} c={c} />
          ))}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Heading>Found</Heading>
        {/* The declared keys, and the other lines by tier: a Scan verifies lines too. */}
        {!clickhouse && <Row label="Foreign keys" value={String(keys)} />}
        <Row label="Verified by a scan" value={String(scan.found.verified - keys)} />
        <Row label="Likely" value={String(scan.found.likely)} />
      </div>
      <div className="text-xs text-foreground-tertiary leading-snug">
        {clickhouse
          ? "The map reads the database's tables, views and columns each time it opens. ClickHouse has no foreign keys, so each line is a Likely line from the names, which a Scan checks. Select a table, or a line, to see its columns and keys."
          : "The map reads the database's catalog each time it opens: its tables, views and declared foreign keys. Select a table, or a line, to see its columns and keys."}
      </div>
      <div className="pt-3 border-t border-border">
        <Button variant="ghost" size="xs" onClick={c.openDeleteMap} data-testid="map-delete">
          <MdDeleteOutline size={13} />
          <span>Delete map…</span>
        </Button>
      </div>
    </div>
  );
}

export function ScanInspector({ c }: { c: DatabaseMapBridge }) {
  const scan = c.scan;
  if (!scan) {
    return (
      <div className="p-3 text-xs text-foreground-tertiary leading-snug">
        Select a collection, or a field on the map, to see its references and the evidence behind
        them.
      </div>
    );
  }
  return scan.status === 'running' ? <Running scan={scan} c={c} /> : <Ended scan={scan} c={c} />;
}
