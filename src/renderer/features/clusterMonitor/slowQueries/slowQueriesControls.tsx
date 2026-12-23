import { InfoTip } from '@renderer/components/infoTip';
import { Menu, type MenuItem } from '@renderer/components/menu';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import {
  isForbiddenError,
  PROFILER_LEVELS,
  type ProfilerEntry
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import type { IconType } from 'react-icons';
import { MdFileDownload, MdStorage, MdTimer } from 'react-icons/md';

// The SlowQueries toolbar's presentational controls: values and callbacks arrive as props, and the
// only state is the export menu's anchor. The pickers are the shared `Select` and the export menu
// the shared `Menu`, which bring the roles, arrow keys and an Escape claim
// (`keybindings/escapeClaims.ts`). Every query and write lives in `slowQueries.controller.ts`, so
// the profiler status reader stays with its writer.

const EXPORT_FORMATS = ['json', 'csv'] as const;

export const ExportButton = ({
  entries,
  onExport,
  exporting
}: {
  /** Only for the count and the disabled state; the controller re-reads the rows. */
  entries: ProfilerEntry[];
  onExport: (format: 'json' | 'csv') => void;
  exporting: boolean;
}) => {
  // The element the menu hangs from, and `null` while it is closed. The logs toolbar's More menu
  // has the same shape.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const items = useMemo<MenuItem[]>(
    () =>
      EXPORT_FORMATS.map((fmt) => ({
        id: fmt,
        label: `Export as ${fmt.toUpperCase()}`,
        onClick: () => onExport(fmt)
      })),
    [onExport]
  );

  return (
    <>
      {/* A menu trigger, not a mode, so an open menu takes the hover ground and not the
          `active` primary tint. The Refresh button beside it is the same primitive. */}
      <ToolbarButton
        ref={triggerRef}
        onClick={() => setAnchor(anchor ? null : triggerRef.current)}
        disabled={entries.length === 0 || exporting}
        className={anchor ? 'bg-hover text-foreground' : undefined}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="Export profiler data"
        aria-label="Export profiler data"
      >
        <MdFileDownload size={14} />
      </ToolbarButton>
      <Menu
        items={items}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        minWidth={120}
      />
    </>
  );
};

/**
 * The icon that says what a picker is for, beside its box.
 *
 * `Select` draws an icon only for the chosen OPTION, so a control icon given as an option icon
 * would repeat on every row of the list. The duration filter needs its icon most: its "All" sits
 * two controls away from the profiling level's own "All" segment.
 */
const PickerIcon = ({ icon: Icon, children }: { icon: IconType; children: ReactNode }) => (
  <span className="flex items-center gap-1 shrink-0">
    <Icon size={12} className="shrink-0 text-foreground-tertiary" aria-hidden />
    {children}
  </span>
);

export const DurationDropdown = ({
  value,
  onChange,
  options
}: {
  value: number;
  onChange: (v: number) => void;
  options: ReadonlyArray<{ label: string; value: number }>;
}) => (
  <PickerIcon icon={MdTimer}>
    {/* A set filter takes the primary border, as the search box in this toolbar does, so the bar
        says that the op count is not the whole list. */}
    <Select
      selectSize="xs"
      disableFocusRing
      aria-label="Duration filter"
      placeholder="All"
      options={options.map((opt) => ({ value: String(opt.value), label: opt.label }))}
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      triggerClassName={value > 0 ? 'border-primary' : undefined}
    />
  </PickerIcon>
);

export const DbSelector = ({
  value,
  onChange,
  databases,
  isLoading,
  error
}: {
  value: string;
  onChange: (v: string) => void;
  databases: string[];
  isLoading: boolean;
  /** Raw so the forbidden branch can still ask `isForbiddenError`. */
  error: unknown;
}) => {
  // The chosen name stays on the trigger even when a refetch has emptied the list.
  const names = value && !databases.includes(value) ? [value, ...databases] : databases;
  // With nothing chosen, the trigger says why the list is empty, so it can be read without
  // opening the popup.
  const placeholder = isLoading
    ? 'Loading…'
    : error
      ? isForbiddenError(error)
        ? 'No permission'
        : 'Failed to load'
      : 'Select DB';

  return (
    <PickerIcon icon={MdStorage}>
      <Select
        selectSize="xs"
        disableFocusRing
        aria-label="Profiler database"
        placeholder={placeholder}
        options={names.map((db) => ({ value: db, label: db }))}
        value={value}
        onChange={onChange}
      />
    </PickerIcon>
  );
};

export const ProfilerControls = ({
  dbName,
  level,
  slowms,
  statusError,
  setLevel,
  isPending
}: {
  dbName: string;
  /** Already defaulted by the controller — `0` and `100` when the status is absent. */
  level: number;
  slowms: number;
  /** Raw: forbidden shows a hint, any other error hides the controls entirely. */
  statusError: unknown;
  setLevel: (level: number) => void;
  isPending: boolean;
}) => {
  if (!dbName) return null;

  if (statusError) {
    if (isForbiddenError(statusError)) {
      return <span className="text-10 text-warning">No dbAdmin access</span>;
    }
    return null;
  }

  return (
    <div className="flex items-center gap-1.5">
      {/*
        `disabled` goes on the group rather than on each segment: a write is in flight and none
        of the three can be pressed. The group's own `ariaLabel` says what the set is for, so the
        segments' accessible names are just their visible words.
      */}
      <SegmentedGroup
        options={PROFILER_LEVELS.map((opt) => ({ key: opt.value, label: opt.label }))}
        value={level}
        onChange={setLevel}
        disabled={isPending}
        ariaLabel="Profiling level"
      />
      <span
        className="text-10 font-mono text-foreground-tertiary"
        title={`Slow query threshold: operations taking longer than ${slowms}ms are captured`}
      >
        {slowms}ms
      </span>
      <InfoTip text="Off — no profiling, only shows existing data.\nSlow — captures operations slower than the threshold (recommended).\nAll — captures every operation (high overhead, use briefly for debugging)." />
    </div>
  );
};
