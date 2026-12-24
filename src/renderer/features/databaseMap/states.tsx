/**
 * The two states that replace the map: a scan that could not start, and a database with nothing
 * in it. Each says what happened in the server's words and offers the one next step.
 */
import { SCAN_NOT_READY_REASON } from '@renderer/features/databaseMap/databaseMap.actions';
import { Button } from '@renderer/primitives/form/button';
import { MdErrorOutline } from 'react-icons/md';
import type { DatabaseMapBridge } from './databaseMap.bridge';

export function ScanFailed({ c }: { c: DatabaseMapBridge }) {
  const error = c.scan?.error;
  const unauthorized = /not authorized|unauthorized/i.test(error?.message ?? '');
  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex items-center justify-center p-6">
      <div
        role="alert"
        className="w-full max-w-md rounded-lg border border-border bg-background-secondary p-4 flex flex-col gap-2.5"
        data-testid="map-scan-failed"
      >
        <div className="flex items-center gap-2">
          <MdErrorOutline size={16} className="shrink-0 text-error" aria-hidden="true" />
          <span className="text-sm font-semibold">The scan could not start</span>
        </div>
        <div className="text-xs leading-relaxed break-words">
          {error?.command ? (
            <>
              The server refused <span className="font-mono">{error.command}</span> on{' '}
              <span className="font-mono">{c.dbName}</span>: {error.message}
            </>
          ) : (
            (error?.message ?? 'Unknown error')
          )}
        </div>
        {unauthorized && (
          <div className="text-xs leading-relaxed text-foreground-tertiary">
            The map reads with <span className="font-mono">listCollections</span>,{' '}
            <span className="font-mono">aggregate</span>,{' '}
            <span className="font-mono">distinct</span>,{' '}
            <span className="font-mono">listIndexes</span> and{' '}
            <span className="font-mono">collStats</span>, which the{' '}
            <span className="font-mono">read</span> role on {c.dbName} grants. Nothing was written,
            and nothing else in the app is affected.
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            variant="secondary"
            size="sm"
            onClick={c.startScan}
            disabled={!c.scanReady}
            {...(c.scanReady ? {} : { title: SCAN_NOT_READY_REASON })}
          >
            Try again
          </Button>
          <Button variant="ghost" size="sm" onClick={c.copyError}>
            Copy the error
          </Button>
        </div>
      </div>
    </div>
  );
}

export function EmptyDatabase({ c }: { c: DatabaseMapBridge }) {
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div
        className="max-w-md flex flex-col items-center gap-3 text-center"
        data-testid="map-empty"
      >
        <h2 className="m-0 text-lg font-semibold">{c.dbName} has no collections</h2>
        <p className="m-0 text-xs leading-relaxed text-foreground-secondary">
          There is nothing to map yet. Scan again once collections exist.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={c.startScan}
          disabled={!c.scanReady}
          {...(c.scanReady ? {} : { title: SCAN_NOT_READY_REASON })}
        >
          Scan again
        </Button>
      </div>
    </div>
  );
}
