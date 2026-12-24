/**
 * The key browser's bars. Three text boxes do three things, so each sits where it acts:
 * - `RedisFilterBar`, the tab's strip: the `MATCH` pattern, the `TYPE` filter and Scan or Stop
 *   (Enter scans); the right side holds the source, Go to key, New Key and Export. The database is
 *   the tab's.
 * - `RedisFindBar` (Go to key, Ctrl+G) reads one key by name and never scans.
 * - `RedisListHead` filters the loaded keys without reading, and switches the list to groups by a
 *   separator when the profile has one.
 */
import { TabToolbar } from '@renderer/components/tabToolbar';
import {
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { FeatureVisible } from '@renderer/featureVisibility/featureVisible';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { RD_KEY_SEPARATORS } from '@shared/providers/redis/redisLimits';
import type { RedisKeyListMode } from '@shared/providers/redis/redisTab';
import { useId, useState } from 'react';
import {
  MdAccountTree,
  MdAdd,
  MdClose,
  MdFileDownload,
  MdNearMe,
  MdSearch,
  MdStop,
  MdViewList
} from 'react-icons/md';
import { copyKeyName, pasteKeyName } from '../keyActions/redisKeyPaste';
import type { RedisBrowserBridge } from './redisBrowser.bridge';

/** The select's value for a type the user types in; never a Redis type name. */
const OTHER = '\u0000other';

/** The core types, the JSON module's, and Other for another module's. */
const TYPES = [
  { value: '', label: 'Any type' },
  { value: 'string', label: 'string' },
  { value: 'hash', label: 'hash' },
  { value: 'list', label: 'list' },
  { value: 'set', label: 'set' },
  { value: 'zset', label: 'zset' },
  { value: 'stream', label: 'stream' },
  { value: 'ReJSON-RL', label: 'JSON' },
  { value: OTHER, label: 'Other…' }
];

const isListed = (type: string) => type !== OTHER && TYPES.some((one) => one.value === type);

const SEPARATORS = RD_KEY_SEPARATORS.filter((one) => one !== '').map((one) => ({
  value: one,
  label: one
}));

export function RedisFilterBar({
  c,
  onNewKey,
  goTo
}: {
  c: RedisBrowserBridge;
  onNewKey?(): void;
  /** Go to key's row: whether it is open, and the button that opens or closes it. */
  goTo?: { open: boolean; onToggle(): void };
}) {
  const patternId = useId();
  // A saved type outside the list opens on Other with its text.
  const [other, setOther] = useState(() => !isListed(c.typeFilter));
  return (
    <TabToolbar
      data-testid="redis-filter-bar"
      right={
        <>
          <span
            className="text-11 text-foreground-tertiary truncate min-w-0 @max-[720px]:hidden"
            title={`${c.profileName} · db${c.database}${c.readOnly ? ' · read-only' : ''}`}
            data-testid="redis-browser-source"
          >
            {c.profileName} · db{c.database}
            {c.readOnly ? ' · Read-only' : ''}
          </span>
          {goTo ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={goTo.onToggle}
              title="Open one key by its name, with no scan (Ctrl+G)"
              aria-label="Go to key"
              aria-expanded={goTo.open}
              data-testid="redis-goto-button"
            >
              <MdNearMe size={13} />
              <span className="@max-[480px]:hidden">Go to key…</span>
            </Button>
          ) : null}
          {/* New Key: its form opens in the inspector's pane. */}
          {onNewKey ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={onNewKey}
              disabled={c.write !== 'allowed'}
              title={
                c.write === 'allowed'
                  ? `Create a key in db${c.database}`
                  : c.write === 'read-only'
                    ? READ_ONLY_EDIT_TEXT
                    : UNKNOWN_WRITE_EDIT_TEXT
              }
              aria-label="New Key"
              data-testid="redis-new-key-button"
            >
              <MdAdd size={13} />
              <span className="@max-[480px]:hidden">New Key</span>
            </Button>
          ) : null}
          {/* Export keys: the tab's pattern and type. The Export toggle of
              the Interface settings hides it, as the tree's Export Keys. */}
          <FeatureVisible id="ctx.sidebar.export">
            <Button
              variant="ghost"
              size="xs"
              onClick={c.exportKeys}
              disabled={c.scanning}
              title={
                c.scanning
                  ? 'Export is off while a scan runs'
                  : `Export the keys of db${c.database} that match the pattern and the type to a file`
              }
              aria-label="Export keys"
              data-testid="redis-export-button"
            >
              <MdFileDownload size={13} />
              <span className="@max-[480px]:hidden">Export</span>
            </Button>
          </FeatureVisible>
        </>
      }
    >
      {/* The label says what the box is: a pattern for the server's scan, not a search of the
          list. It goes under 720 px, where the placeholder and the name say it. */}
      <label
        htmlFor={patternId}
        className="text-xs text-foreground-secondary shrink-0 @max-[720px]:hidden"
      >
        Scan pattern
      </label>
      <Input
        id={patternId}
        value={c.pattern}
        onChange={(event) => c.setPattern(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') c.startScan();
        }}
        placeholder="Pattern, such as user:*"
        aria-label="Scan pattern"
        title="The SCAN MATCH pattern: * matches any text"
        error={c.patternError ?? undefined}
        inputSize="xs"
        wrapperClassName="w-56 min-w-0 shrink"
        className="font-mono"
        data-testid="redis-pattern-input"
      />
      <Select
        options={TYPES}
        value={other ? OTHER : c.typeFilter}
        onChange={(value) => {
          setOther(value === OTHER);
          c.setTypeFilter(value === OTHER ? '' : value);
        }}
        selectSize="xs"
        className="w-28 shrink-0"
        aria-label="Key type"
      />
      {other && (
        <Input
          value={c.typeFilter}
          onChange={(event) => c.setTypeFilter(event.target.value.trim())}
          onKeyDown={(event) => {
            if (event.key === 'Enter') c.startScan();
          }}
          placeholder="Type, such as MBbloom--"
          aria-label="Other key type"
          title="A module's type name, as TYPE gives it"
          error={c.typeError ?? undefined}
          inputSize="xs"
          wrapperClassName="w-36 min-w-0 shrink"
          className="font-mono"
          data-testid="redis-type-input"
        />
      )}
      {c.scanning ? (
        <Button
          variant="secondary"
          size="xs"
          onClick={c.stop}
          disabled={c.stopping}
          title="Stop the scan between two calls"
          aria-label="Stop"
          data-testid="redis-stop-button"
        >
          <MdStop size={13} />
          <span>Stop</span>
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="xs"
          onClick={c.startScan}
          title={`Scan db${c.database} with the pattern and the type`}
          aria-label="Scan"
          data-testid="redis-scan-button"
        >
          <MdSearch size={13} />
          <span>Scan</span>
        </Button>
      )}
    </TabToolbar>
  );
}

/**
 * Go to key's row: it reads one key by its display text and never scans.
 * Enter reads the key and Escape closes the row.
 */
export function RedisFindBar({ c, onClose }: { c: RedisBrowserBridge; onClose?(): void }) {
  const [goTo, setGoTo] = useState('');
  return (
    <TabToolbar
      nested
      data-testid="redis-find-bar"
      right={
        onClose ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={onClose}
            title="Close (Esc)"
            aria-label="Close Go to key"
            data-testid="redis-goto-close"
          >
            <MdClose size={13} />
          </Button>
        ) : undefined
      }
    >
      <Input
        value={goTo}
        onChange={(event) => setGoTo(event.target.value)}
        onPaste={(event) => pasteKeyName(event, setGoTo)}
        onCopy={copyKeyName}
        onCut={copyKeyName}
        onKeyDown={(event) => {
          if (event.key === 'Enter') c.goToKey(goTo);
          else if (event.key === 'Escape') onClose?.();
        }}
        autoFocus={onClose !== undefined}
        placeholder="The exact key name, then Enter"
        aria-label="Go to key"
        title="The key's name as the list shows it: a byte as \xNN, a backslash as \\"
        error={c.goToError ?? undefined}
        inputSize="xs"
        wrapperClassName="w-80 min-w-0 shrink"
        data-testid="redis-goto-input"
      />
      <span
        className="text-11 text-foreground-tertiary truncate min-w-0 @max-[480px]:hidden"
        title="Go to key reads one key. It does not scan."
      >
        Reads one key. It does not scan.
      </span>
    </TabToolbar>
  );
}

/**
 * The key list's own head: Filter loaded keys narrows the loaded list and reads nothing, and the
 * switch draws the list flat or in groups. Both change the list only, so they sit on it.
 */
export function RedisListHead({ c }: { c: RedisBrowserBridge }) {
  const noSeparator = c.separator === '';
  const modes = [
    // The labels go in a narrow list and the icons stay, so the head holds at every width.
    { key: 'list', label: 'List', icon: MdViewList, labelClass: '@max-[360px]:hidden' },
    {
      key: 'grouped',
      label: 'Grouped',
      icon: MdAccountTree,
      labelClass: '@max-[360px]:hidden',
      disabled: noSeparator,
      ...(noSeparator ? { description: 'This connection has no key separator.' } : {})
    }
  ] as const;
  return (
    <div
      className="@container flex items-center gap-2 px-2 py-1 border-b border-border min-w-0"
      data-testid="redis-list-head"
    >
      <Input
        value={c.filterText}
        onChange={(event) => c.setFilter(event.target.value)}
        placeholder="Filter loaded keys"
        aria-label="Filter loaded keys"
        title="Shows the loaded keys that hold the text; reads nothing"
        inputSize="xs"
        wrapperClassName="flex-1 min-w-0"
        data-testid="redis-filter-input"
      />
      <SegmentedGroup<RedisKeyListMode>
        options={modes}
        value={noSeparator ? 'list' : c.listMode}
        onChange={c.setListMode}
        size="xs"
        ariaLabel="Key list"
        testIdPrefix="redis-list-mode"
      />
      {c.listMode === 'grouped' && !noSeparator && (
        <Select
          options={SEPARATORS}
          value={c.separator}
          onChange={c.setSeparator}
          selectSize="xs"
          className="w-14 shrink-0"
          aria-label="Key separator"
        />
      )}
    </div>
  );
}
