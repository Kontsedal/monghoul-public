/**
 * The Database Map tab: one toolbar, then the body for the phase and view. The toolbar is the
 * standard `TabToolbar` (`.wiki/guides/tab-conventions.md`), all `xs`: the view switch, the map's
 * controls, then the status line, scan settings and the scan button, which is not the saturated
 * fill (the first-run Start scan is the tab's verb). Progress shows in the band under the toolbar
 * and in the footer (`scanProgress.tsx`); the toolbar only offers Stop.
 */

import { Menu } from '@renderer/components/menu';
import { TabToolbar } from '@renderer/components/tabToolbar';
import { SCAN_NOT_READY_REASON } from '@renderer/features/databaseMap/databaseMap.actions';
import { isCatalogMap, mapEngine } from '@renderer/features/databaseMap/databaseMap.sql';
import type { DatabaseMapView as ViewKind } from '@renderer/features/databaseMap/databaseMap.types';
import type { FieldsMode, ShowFilter } from '@renderer/features/databaseMap/mapModel';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { Button } from '@renderer/primitives/form/button';
import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { timeAgo } from '@renderer/utils/formatters';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import type { FindingKind } from '@shared/databaseMap/databaseMap';
import { FINDING_KIND_LABEL } from '@shared/databaseMap/databaseMapFindings';
import { memo, useState } from 'react';
import {
  MdAdd,
  MdExpandMore,
  MdFileDownload,
  MdPlayArrow,
  MdRefresh,
  MdStop
} from 'react-icons/md';
import { MapWorkspace } from './canvas/mapWorkspace';
import { CollectionsView } from './collectionsView';
import type { DatabaseMapBridge } from './databaseMap.bridge';
import { FindingsView } from './findings/findingsView';
import { NarrowList } from './narrowList';
import { FirstRun } from './scan/firstRun';
import { ScanBand } from './scan/scanProgress';
import { ScanSettingsMenu } from './scan/scanSettingsMenu';
import { EmptyDatabase, ScanFailed } from './states';

function views(findingCount: number, catalog = false): SegmentedOption<ViewKind>[] {
  return [
    { key: 'map', label: 'Map' },
    { key: 'collections', label: catalog ? 'Relations' : 'Collections' },
    { key: 'findings', label: findingCount > 0 ? `Findings ${findingCount}` : 'Findings' }
  ];
}

const FIELDS: SegmentedOption<FieldsMode>[] = [
  { key: 'keys', label: 'Keys' },
  { key: 'all', label: 'All fields' }
];

function statusLine(c: DatabaseMapBridge): string {
  const collections = c.map?.collections.length ?? 0;
  // A PostgreSQL map counts relations, foreign keys and the other lines, read from the catalog
  // and its Scan.
  if (isCatalogMap(c.map)) {
    const keys = c.shown.filter((line) => line.origin === 'catalog').length;
    const others = c.shown.length - keys;
    const read = c.scanning
      ? ' · scanning'
      : c.map?.scannedAt
        ? ` · read ${timeAgo(Date.parse(c.map.scannedAt), 'coarse')}`
        : '';
    // ClickHouse has no foreign keys: its tables and its Likely lines.
    if (mapEngine(c.map) === 'clickhouse') {
      return `${collections} ${collections === 1 ? 'table' : 'tables'} · ${others} ${
        others === 1 ? 'line' : 'lines'
      }${read}`;
    }
    // A SQLite file has tables and views, not relations of schemas.
    if (mapEngine(c.map) === 'sqlite') {
      const views = c.map?.collections.filter((node) => node.kind === 'view').length ?? 0;
      const tables = collections - views;
      return `${tables} ${tables === 1 ? 'table' : 'tables'}${
        views > 0 ? ` · ${views} ${views === 1 ? 'view' : 'views'}` : ''
      } · ${keys} ${keys === 1 ? 'foreign key' : 'foreign keys'}${
        others > 0 ? ` · ${others} more ${others === 1 ? 'line' : 'lines'}` : ''
      }${read}`;
    }
    const noun = 'relation';
    return `${collections} ${collections === 1 ? noun : `${noun}s`} · ${keys} ${
      keys === 1 ? 'foreign key' : 'foreign keys'
    }${others > 0 ? ` · ${others} more ${others === 1 ? 'line' : 'lines'}` : ''}${read}`;
  }
  const lead = `${collections} ${collections === 1 ? 'collection' : 'collections'}`;
  if (c.scanning) return `${lead} · scanning`;
  if (!c.scan) return `${lead} · not scanned yet`;
  const relationships = c.shown.length;
  const when = c.map?.scannedAt
    ? ` · scanned ${timeAgo(Date.parse(c.map.scannedAt), 'coarse')}`
    : '';
  return `${lead} · ${relationships} ${relationships === 1 ? 'relationship' : 'relationships'}${when}`;
}

function ScanButton({ c }: { c: DatabaseMapBridge }) {
  const labels = c.toolbarFit.showLabels;
  if (c.scanning) {
    return (
      <Button
        variant="secondary"
        size="xs"
        onClick={c.stopScan}
        title="Stop the scan"
        aria-label="Stop the scan"
      >
        <MdStop size={13} />
        {labels && <span>Stop</span>}
      </Button>
    );
  }
  const resumable = c.scan?.status === 'stopped' && c.scan.remaining > 0;
  return (
    <Button
      variant="secondary"
      size="xs"
      disabled={!c.scanReady}
      onClick={resumable ? c.resumeScan : c.startScan}
      title={
        !c.scanReady
          ? SCAN_NOT_READY_REASON
          : resumable
            ? 'Resume the scan where it stopped'
            : isCatalogMap(c.map)
              ? 'Check the likely lines against their values'
              : 'Scan the database again'
      }
      aria-label={resumable ? 'Resume scan' : 'Scan'}
    >
      {resumable ? <MdPlayArrow size={13} /> : <MdRefresh size={13} />}
      {labels && <span>{resumable ? 'Resume scan' : 'Scan'}</span>}
    </Button>
  );
}

/** Image… opens the dialog; the three text exports write a file, and Mermaid can be copied. */
function ExportMenu({ c }: { c: DatabaseMapBridge }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        variant="secondary"
        size="xs"
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label="Export"
        title="Export the map as an image, a Mermaid diagram, a data dictionary or JSON"
      >
        <MdFileDownload size={13} />
        {c.toolbarFit.showLabels && <span>Export</span>}
        <MdExpandMore size={12} />
      </Button>
      <Menu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        sections={toMenuSections(c.exportMenu)}
      />
    </>
  );
}

function FindingControls({ c }: { c: DatabaseMapBridge }) {
  const kinds = [
    { value: 'all', label: 'All' },
    ...c.findingKinds.map((kind) => ({ value: kind, label: FINDING_KIND_LABEL[kind] }))
  ];
  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className="text-10 text-foreground-tertiary">Kind</span>
        <Select
          selectSize="xs"
          aria-label="Kind"
          options={kinds}
          value={c.findingKind}
          onChange={(value) => c.setFindingKind(value as FindingKind | 'all')}
        />
      </div>
      {(c.hiddenFindingCount > 0 || c.showHidden) && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => c.setShowHidden(!c.showHidden)}
          aria-pressed={c.showHidden}
          data-testid="findings-hidden"
        >
          {c.showHidden ? 'Back to findings' : `${c.hiddenFindingCount} hidden`}
        </Button>
      )}
    </>
  );
}

export function Toolbar({ c }: { c: DatabaseMapBridge }) {
  const onMap = c.view === 'map' && c.phase === 'ready';
  const onFindings = c.view === 'findings' && c.phase === 'ready';
  const showOptions = [
    { value: 'default', label: 'Verified and likely' },
    { value: 'possible', label: `Also possible${c.possibleCount ? ` (${c.possibleCount})` : ''}` },
    { value: 'dismissed', label: `Dismissed${c.dismissedCount ? ` (${c.dismissedCount})` : ''}` }
  ];
  return (
    <TabToolbar
      right={
        <div className="flex items-center gap-2 min-w-0">
          {c.toolbarFit.showStatus && (
            <span
              className="text-10 font-mono tabular-nums text-foreground-tertiary truncate"
              title={statusLine(c)}
            >
              {statusLine(c)}
            </span>
          )}
          {c.phase === 'ready' && <ExportMenu c={c} />}
          {/* A PostgreSQL map's Scan checks its likely lines. The settings beside it
              change the time limit and sample size after the first scan. */}
          {c.phase !== 'first-run' && c.phase !== 'loading' && (
            <>
              <ScanSettingsMenu c={c} />
              <ScanButton c={c} />
            </>
          )}
        </div>
      }
    >
      <SegmentedGroup
        options={views(c.findingCount, isCatalogMap(c.map))}
        value={c.view}
        onChange={c.setView}
        ariaLabel="Map view"
      />
      {onFindings && <FindingControls c={c} />}
      {onMap && (
        <>
          <SegmentedGroup
            options={FIELDS}
            value={c.fieldsMode}
            onChange={c.setFieldsMode}
            ariaLabel="Fields on the map"
          />
          {/* The word beside the control, not `Select`'s stacked label: that puts a second line
              in a 24px row, and the toolbar is one row by rule. */}
          <div className="flex items-center gap-1.5">
            <span className="text-10 text-foreground-tertiary">Show</span>
            <Select
              selectSize="xs"
              aria-label="Show"
              options={showOptions}
              value={c.show}
              onChange={(value) => c.setShow(value as ShowFilter)}
            />
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => c.openAddRelationship()}
            title="Add a relationship the scan did not find"
            aria-label="Add relationship"
          >
            <MdAdd size={13} />
            {c.toolbarFit.showLabels && <span>Add relationship</span>}
          </Button>
        </>
      )}
    </TabToolbar>
  );
}

function Body({ c }: { c: DatabaseMapBridge }) {
  switch (c.phase) {
    case 'loading':
      return (
        <div className="flex-1 flex items-center justify-center">
          <Loader size="small" />
        </div>
      );
    case 'error':
      return (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="flex flex-col items-start gap-2.5">
            <AlertBox variant="error" title="The map could not be read">
              {c.errorMessage ?? 'Unknown error'}
            </AlertBox>
            {/* A failed read is never a dead end: read again, or Scan with the defaults. */}
            <Button variant="secondary" size="sm" onClick={c.retryMap}>
              Retry
            </Button>
          </div>
        </div>
      );
    case 'first-run':
      return <FirstRun c={c} />;
    case 'failed':
      return <ScanFailed c={c} />;
    case 'empty':
      return <EmptyDatabase c={c} />;
    default:
      if (c.view === 'collections') return <CollectionsView c={c} />;
      if (c.view === 'findings') return <FindingsView c={c} />;
      return c.isNarrow ? <NarrowList c={c} /> : <MapWorkspace c={c} />;
  }
}

export const DatabaseMapView = memo(function DatabaseMapView({
  controller: c
}: {
  controller: DatabaseMapBridge;
}) {
  return (
    <div
      ref={c.containerRef}
      className="flex flex-col h-full min-h-0 bg-background"
      data-testid="database-map"
    >
      <Toolbar c={c} />
      {c.phase === 'ready' && c.scanning && c.scan && (
        <ScanBand scan={c.scan} {...(isCatalogMap(c.map) ? { unit: 'lines' } : {})} />
      )}
      <div className="flex-1 min-h-0 flex flex-col">
        <Body c={c} />
      </div>
    </div>
  );
});
