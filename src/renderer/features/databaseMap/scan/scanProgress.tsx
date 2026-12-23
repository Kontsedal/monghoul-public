/**
 * A running scan, where the user is looking: a band under the toolbar in every view, whatever is
 * selected, and a board in the middle of the map while it has nothing to draw yet.
 *
 * The progress shows here, and not only in the inspector with nothing selected, so a click on a
 * box does not hide it and the middle of the tab does not stay still while the scan runs. The
 * inspector keeps the detail: the budget, the slowest command and the gaps.
 */
import { cn } from '@renderer/utils/cn';
import type {
  CollectionScanStatus,
  DatabaseMapCollection,
  DatabaseMapScan
} from '@shared/databaseMap/databaseMap';
import { MdCheck, MdRemove, MdSync, MdWarningAmber } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';

/**
 * Seconds so far, seconds left at the rate so far, and the share of collections done. The seconds
 * are the scan's run time, so the hours a stopped scan waited for Resume do not count.
 */
export function scanTiming(scan: DatabaseMapScan) {
  const { collectionsDone, collectionsTotal } = scan.progress;
  const elapsed = Math.max(0, Math.round(scan.elapsedMs / 1000));
  const rate = collectionsDone > 0 ? elapsed / collectionsDone : 0;
  const left = rate > 0 ? Math.round(rate * (collectionsTotal - collectionsDone)) : null;
  const percent = collectionsTotal > 0 ? Math.round((collectionsDone / collectionsTotal) * 100) : 0;
  return { elapsed, left, percent };
}

/** What the scan is doing now, in one line. */
export function describeNow(scan: DatabaseMapScan): string | null {
  const current = scan.progress.current;
  if (!current) return null;
  if (current.step === 'sampling') {
    return `Sampling ${current.collection}${current.total ? ` · ${current.done ?? 0} of ${current.total} documents` : ''}`;
  }
  if (current.step === 'checking') {
    return `Checking ${current.collection}.${current.path ?? ''} against ${current.target ?? ''}${current.total ? ` · ${current.total} values` : ''}`;
  }
  return `Reading the size and indexes of ${current.collection}`;
}

function timeText(elapsed: number, left: number | null): string {
  return `${elapsed} s${left !== null ? ` · about ${left} s left` : ''}`;
}

function foundText(scan: DatabaseMapScan): string {
  const found = scan.found.verified + scan.found.likely;
  if (found === 0) return 'No references yet';
  return `${found} ${found === 1 ? 'reference' : 'references'} found`;
}

/** The bar itself: the collections done, as a share of the track. */
function Track({ percent, className }: { percent: number; className?: string }) {
  return (
    <div
      className={cn('bg-border overflow-hidden', className)}
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Scan progress"
    >
      <div
        className="h-full bg-primary motion-safe:transition-[width] motion-safe:duration-500"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/**
 * The strip under the toolbar while a scan runs, in every view. A PostgreSQL map's Scan counts
 * the lines it checks.
 */
export function ScanBand({ scan, unit = 'collections' }: { scan: DatabaseMapScan; unit?: string }) {
  const { elapsed, left, percent } = scanTiming(scan);
  const now = describeNow(scan);
  const { collectionsDone, collectionsTotal } = scan.progress;
  return (
    <div
      className="relative shrink-0 border-b border-border bg-background"
      data-testid="map-scan-band"
    >
      {/* Squeezes, never wraps: the "now" line goes first, then the counts, and the label
          truncates last with its full text in the tooltip. */}
      <div className="@container flex items-center gap-x-3 px-2 h-7 min-w-0 text-11">
        <MdSync
          size={13}
          className="shrink-0 text-primary motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span
          className="min-w-0 truncate font-medium tabular-nums"
          title={`Scanning · ${collectionsDone} of ${collectionsTotal} ${unit}`}
        >
          Scanning · {collectionsDone} of {collectionsTotal} {unit}
        </span>
        {now && (
          <span
            className="min-w-0 flex-1 truncate text-foreground-secondary @max-[560px]:hidden"
            title={now}
          >
            {now}
          </span>
        )}
        <span className="ml-auto shrink-0 text-10 font-mono tabular-nums text-foreground-tertiary @max-[420px]:hidden">
          {foundText(scan)} · {timeText(elapsed, left)}
        </span>
      </div>
      <Track percent={percent} className="absolute left-0 right-0 bottom-0 h-0.5" />
    </div>
  );
}

const STATUS_LABEL: Record<CollectionScanStatus | 'now', string> = {
  now: 'Scanning now',
  done: 'Scanned',
  pending: 'Waiting',
  unknown: 'Did not answer; its references are unknown',
  skipped: 'Not sampled: a view or GridFS chunks'
};

/** A collection's state as the scan moves: the one it reads now, done, waiting, or a gap. */
export function collectionState(
  collection: Pick<DatabaseMapCollection, 'name' | 'status'>,
  scan: DatabaseMapScan | null
): CollectionScanStatus | 'now' {
  if (scan?.status === 'running' && scan.progress.current?.collection === collection.name) {
    return 'now';
  }
  return collection.status;
}

export function CollectionStateIcon({ state }: { state: CollectionScanStatus | 'now' }) {
  const label = STATUS_LABEL[state];
  switch (state) {
    case 'now':
      return (
        <MdSync
          size={12}
          className="shrink-0 text-primary motion-safe:animate-spin"
          role="img"
          aria-label={label}
        />
      );
    case 'done':
      return (
        <MdCheck
          size={12}
          className="shrink-0 text-foreground-tertiary"
          role="img"
          aria-label={label}
        />
      );
    case 'unknown':
      return (
        <MdWarningAmber size={12} className="shrink-0 text-warning" role="img" aria-label={label} />
      );
    case 'skipped':
      return (
        <MdRemove
          size={12}
          className="shrink-0 text-foreground-tertiary"
          role="img"
          aria-label={label}
        />
      );
    default:
      return null;
  }
}

/**
 * The middle of the map while a scan runs and nothing is drawn yet: every collection with its
 * state, the one being read now first among equals, and what was found so far.
 */
export function ScanBoard({ c, scan }: { c: DatabaseMapBridge; scan: DatabaseMapScan }) {
  const { elapsed, left, percent } = scanTiming(scan);
  const now = describeNow(scan);
  const collections = c.map?.collections ?? [];
  return (
    <div className="flex-1 min-h-0 overflow-y-auto" data-testid="map-scan-board">
      <div className="mx-auto max-w-[680px] px-6 py-10 flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-3">
            <h2 className="m-0 text-sm font-semibold">Scanning {c.dbName}</h2>
            <span className="ml-auto text-10 font-mono tabular-nums text-foreground-tertiary">
              {timeText(elapsed, left)}
            </span>
          </div>
          <Track percent={percent} className="h-1.5 rounded-full" />
          <div className="flex items-baseline gap-3 text-xs">
            <span className="font-medium tabular-nums">
              {scan.progress.collectionsDone} of {scan.progress.collectionsTotal} collections
            </span>
            {now && (
              <span className="min-w-0 truncate text-foreground-secondary" title={now}>
                {now}
              </span>
            )}
          </div>
        </div>
        <ul className="m-0 p-0 list-none flex flex-wrap gap-1.5" aria-label="Collections">
          {collections.map((collection) => {
            const state = collectionState(collection, scan);
            return (
              <li
                key={collection.name}
                className={cn(
                  'h-6 max-w-full inline-flex items-center gap-1.5 px-2 rounded-md border font-mono text-10',
                  state === 'now'
                    ? 'border-primary text-foreground'
                    : state === 'pending'
                      ? 'border-dashed border-border text-foreground-tertiary'
                      : 'border-border text-foreground-secondary'
                )}
                title={`${collection.name}: ${STATUS_LABEL[state]}`}
              >
                <CollectionStateIcon state={state} />
                <span className="truncate">{collection.name}</span>
              </li>
            );
          })}
        </ul>
        <p className="m-0 text-xs text-foreground-secondary leading-relaxed">
          {foundText(scan)}. Each reference is drawn on the map as soon as the scan finds it, and
          the map fits itself around them until you move it. Stop keeps everything found.
        </p>
      </div>
    </div>
  );
}
