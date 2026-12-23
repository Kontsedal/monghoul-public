/**
 * The scan settings beside Scan and Resume: the button states the time limit and the
 * sample size in words, and its menu changes them for the next Scan or Resume. The first-run
 * screen shows the same two settings as selects, and this is the way to them after the first scan.
 */
import { Menu, type MenuSection } from '@renderer/components/menu';
import { SCAN_NOT_READY_REASON } from '@renderer/features/databaseMap/databaseMap.actions';
import { isCatalogMap } from '@renderer/features/databaseMap/databaseMap.sql';
import {
  DEADLINES,
  SAMPLE_HEADING,
  SAMPLE_SIZES,
  type ScanUnit,
  scanSettingsText,
  scanSettingsTitle,
  VERIFY_LABEL
} from '@renderer/features/databaseMap/scan/scanSettings';
import { Button } from '@renderer/primitives/form/button';
import { useState } from 'react';
import { MdExpandMore, MdTune } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';

/** A SQL map's Scan checks values per line. */
const unitOf = (c: DatabaseMapBridge): ScanUnit => (isCatalogMap(c.map) ? 'values' : 'documents');

function sections(c: DatabaseMapBridge): MenuSection[] {
  const options = c.scanOptions;
  const unit = unitOf(c);
  const all: MenuSection[] = [
    {
      id: 'deadline',
      title: 'Stop the scan after',
      items: DEADLINES.map((d) => ({
        id: `deadline-${d.seconds}`,
        label: d.label,
        checked: options.deadlineSeconds === d.seconds,
        onClick: () => c.setScanOptions({ ...options, deadlineSeconds: d.seconds })
      }))
    },
    {
      id: 'sample',
      title: SAMPLE_HEADING[unit],
      items: SAMPLE_SIZES.map((size) => ({
        id: `sample-${size}`,
        label: size.toLocaleString(),
        checked: options.sampleSize === size,
        onClick: () => c.setScanOptions({ ...options, sampleSize: size })
      }))
    },
    {
      // The seed keeps the check off in every new tab, so the menu turns it back on.
      id: 'check',
      items: [
        {
          id: 'verify',
          label: VERIFY_LABEL,
          checkbox: true,
          checked: options.verify,
          keepOpen: true,
          onClick: () => c.setScanOptions({ ...options, verify: !options.verify })
        }
      ]
    }
  ];
  // A SQL map's Scan always checks the values: no check to turn off.
  return unit === 'values' ? all.filter((section) => section.id !== 'check') : all;
}

export function ScanSettingsMenu({ c }: { c: DatabaseMapBridge }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const settings = scanSettingsText(c.scanOptions, unitOf(c));
  // During a scan the values are the next scan's, not the running one's.
  const text = c.scanning ? `Next: ${settings}` : settings;
  return (
    <>
      <Button
        variant="secondary"
        size="xs"
        disabled={!c.scanReady}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label={`Scan settings: ${settings}`}
        title={c.scanReady ? scanSettingsTitle(c.scanOptions, unitOf(c)) : SCAN_NOT_READY_REASON}
        data-testid="map-scan-settings"
      >
        <MdTune size={13} />
        {c.toolbarFit.showSettingsText && <span className="tabular-nums">{text}</span>}
        <MdExpandMore size={12} />
      </Button>
      <Menu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        sections={sections(c)}
      />
    </>
  );
}
