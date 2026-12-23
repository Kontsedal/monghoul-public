/**
 * The pieces one connection-tree row is drawn from: its icon, its badges, the filter's highlight,
 * the folder rename field, the refresh button, and the status line under a list.
 *
 * `buildTreeNodes` (`features/sidebar/sidebar.helpers.ts`) decides which pieces a row gets, as data,
 * and `sidebarTreeNodes.tsx` puts each row together from these pieces.
 * Nothing here reads React state except `FolderLabelEditor`, which is a component, and
 * `RefreshButton`, which reads the feature visibility context.
 */

import { engineIconOf } from '@renderer/components/engineIcons';
import type { StatusLine } from '@renderer/features/sidebar/rows/sidebar.rows';
import { FeatureVisible } from '@renderer/featureVisibility/featureVisible';
import { cn } from '@renderer/utils/cn';
import { isCollectionId, parseCollectionChildId } from '@shared/tree/treeChildIds';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  MdLink as ConnectionIcon,
  MdLinkOff as ConnectionOffIcon,
  MdStorage as DatabaseIcon,
  MdErrorOutline as ErrorIcon,
  MdList as IndexesIcon,
  MdKey as IndexIcon,
  MdRefresh as RefreshIcon,
  MdSchema as SchemaIcon,
  MdTableChart as TableIcon,
  MdShield as ValidationIcon
} from 'react-icons/md';

/*
 * The fallback icon colour is neutral. Every icon here takes its connection's colour, which means
 * only which connection (`workspace/tabPanel/tabPanel.view.tsx`). A `--color-primary` fallback would look
 * like a connection deliberately coloured green (a `colorPicker` preset) and spend primary on
 * nothing chosen (`.wiki/guides/ui-guide.md`, principle 2). The icon's shape already says what the
 * row is.
 */
const ICON_FALLBACK = 'var(--color-foreground-tertiary)';

/**
 * The loading mark for a row with no refresh button: one spinning ring in the connection colour.
 *
 * One animation on a 16px target, not a stack of them: `.wiki/guides/ui-guide.md` principle 6.
 * A connection, database or `indexes` row does not use this at all, because its refresh button
 * spins instead and the row keeps its icon.
 */
function renderLoadingIcon(connectionColor?: string) {
  const c = connectionColor || ICON_FALLBACK;
  return (
    <span className="flex items-center justify-center" style={{ width: 16, height: 16 }}>
      <span
        className="block rounded-full border-2 animate-spin motion-reduce:animate-none"
        style={{
          width: 12,
          height: 12,
          borderColor: `color-mix(in srgb, ${c} 25%, transparent)`,
          borderTopColor: c
        }}
      />
    </span>
  );
}

/**
 * A connection's engine logo, in the connection's colour or the theme's, with a dot at its top
 * right while the connection is open. The logo keeps full strength when the connection is closed:
 * dimming it would make most connections look disabled. The shield of a protected connection takes
 * the bottom right.
 */
function EngineConnectionIcon({
  engine,
  color,
  connected
}: {
  engine: string;
  color: string;
  connected: boolean;
}) {
  const Logo = engineIconOf(engine);
  return (
    <span className="relative flex items-center justify-center" style={{ width: 16, height: 16 }}>
      <Logo size={15} color={color} aria-hidden="true" />
      {connected && (
        <span
          className="absolute rounded-full"
          data-testid="connection-open-dot"
          style={{
            top: -1,
            right: -2,
            width: 6,
            height: 6,
            backgroundColor: color,
            boxShadow: '0 0 0 1.5px var(--color-background)'
          }}
        />
      )}
    </span>
  );
}

/**
 * The icon for a tree id, in the connection's colour.
 *
 * A connection's icon is its engine's logo, and a dot says whether the sidecar holds a client for
 * it. A row with no engine says so by SHAPE: a whole link when it does, a broken link when it does
 * not. Neither dims the icon or the label: most connections are not open most of the time, and a
 * dimmed row would look disabled. The colour stays the connection's own, so identity and state
 * are two marks on two channels.
 */
export function renderIcon(
  itemId: string,
  isLoading: boolean,
  connectionColor?: string,
  isConnected = true,
  engine?: string
) {
  if (isLoading) return renderLoadingIcon(connectionColor);
  const c = connectionColor || ICON_FALLBACK;

  if (itemId.startsWith('connection:')) {
    if (engine) return <EngineConnectionIcon engine={engine} color={c} connected={isConnected} />;
    return isConnected ? (
      <ConnectionIcon size={16} color={c} />
    ) : (
      <ConnectionOffIcon size={16} color={c} />
    );
  }
  if (itemId.startsWith('db:')) {
    return <DatabaseIcon size={16} color={c} />;
  }
  if (isCollectionId(itemId)) {
    return <TableIcon size={16} color={c} />;
  }
  switch (parseCollectionChildId(itemId)?.kind) {
    case 'indexes':
      return <IndexesIcon size={16} color={c} />;
    case 'index':
      return <IndexIcon size={16} color={c} />;
    case 'validation':
      return <ValidationIcon size={16} color={c} />;
    case 'schema':
      return <SchemaIcon size={16} color={c} />;
    default:
      return null;
  }
}

export function renderValidationBadge(validation: { level: string; action: string }) {
  const levelColor = validation.level === 'strict' ? 'var(--color-warning)' : 'var(--color-info)';

  return (
    <span
      className="ml-1 flex items-center gap-1 px-1.5 py-0.5 rounded cursor-default"
      style={{ backgroundColor: 'var(--color-background-tertiary)' }}
    >
      <span className="text-10 font-medium" style={{ color: levelColor }}>
        {validation.level}
      </span>
      <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
        ·
      </span>
      <span
        className="text-10 font-medium"
        style={{
          color:
            validation.action === 'warn'
              ? 'var(--color-warning)'
              : 'var(--color-foreground-secondary)'
        }}
      >
        {validation.action}
      </span>
    </span>
  );
}

/** Wrap a tree icon with a small shield overlay in the bottom-right corner */
export const withShieldOverlay = (icon: React.ReactNode) => (
  <div
    className="relative flex items-center justify-center"
    style={{ width: 16, height: 16, overflow: 'visible', marginRight: 2 }}
  >
    {icon}
    <ValidationIcon
      size={8}
      className="absolute"
      style={{
        right: -3,
        bottom: -2,
        color: 'var(--color-warning)',
        filter: 'drop-shadow(0 0 1px var(--color-background))'
      }}
    />
  </div>
);

/**
 * Highlight matching portions of text when a search term is active.
 *
 * The mark's rounded ground is a `box-shadow`, not padding. Padding takes layout space, so it
 * would open a visible gap inside the word it marks: the term `ord` would draw "ord ers". A shadow
 * paints the same ground and moves no letter.
 */
export function highlightLabel(name: string, normalizedSearch: string): React.ReactNode {
  if (!normalizedSearch) return name;
  const lowerName = name.toLowerCase();
  const idx = lowerName.indexOf(normalizedSearch);
  if (idx === -1) return name;

  const before = name.slice(0, idx);
  const match = name.slice(idx, idx + normalizedSearch.length);
  const after = name.slice(idx + normalizedSearch.length);
  const ground = 'color-mix(in srgb, var(--color-highlight) 30%, transparent)';

  return (
    <>
      {before}
      <span
        style={{
          backgroundColor: ground,
          borderRadius: '2px',
          boxShadow: `0 0 0 1px ${ground}`
        }}
      >
        {match}
      </span>
      {after}
    </>
  );
}

/**
 * The index count on a tree node: a bare number, like `SectionHeader`'s count. The caller guards
 * `coll.indexes?.length`, so `count` is never 0. No chip: it would be a second mark for one fact
 * (`.wiki/guides/ui-guide.md`, principle 1) and lowers contrast (4.50-4.62:1 on a chip against
 * 4.89-5.26:1 bare). `renderValidationBadge` keeps its chip because there the ground groups two
 * coloured words that carry state.
 */
export function renderCollectionCountBadge(count: number) {
  return (
    <span className="ml-1.5 shrink-0 text-10 font-normal tabular-nums cursor-default text-[var(--color-foreground-secondary)]">
      {count.toLocaleString('en-US')}
    </span>
  );
}

export const FolderLabelEditor: React.FC<{
  initialName: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}> = ({ initialName, onCommit, onCancel }) => {
  const [value, setValue] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const commit = () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== initialName) {
      onCommit(trimmed);
    } else {
      onCancel();
    }
  };

  return (
    <input
      autoComplete="off"
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') onCancel();
        e.stopPropagation();
      }}
      onClick={(e) => e.stopPropagation()}
      className="text-sm font-medium bg-transparent border-none outline-none w-full"
      style={{ color: 'var(--color-foreground)' }}
    />
  );
};

/**
 * The refresh button at the end of a connection, database or `indexes` row. It shows on hover and
 * on the keyboard cursor, and spins while the row is busy (the row's only loading mark); a busy row
 * ignores a click. It is a mouse shortcut like the chevron (F5 and the menu do the same), so it is
 * `tabIndex={-1}` and `aria-hidden` and the tree stays one tab stop. `sidebar.rowRefresh` in the
 * feature registry hides it, but the spinner still shows while busy.
 */
export function RefreshButton({
  rowId,
  label,
  busy,
  onRefresh
}: {
  rowId: string;
  label: string;
  busy: boolean;
  onRefresh: () => void;
}) {
  const icon = (
    <RefreshIcon
      size={14}
      aria-hidden="true"
      className={busy ? 'animate-spin motion-reduce:animate-none' : undefined}
    />
  );
  const spinnerOnly = busy ? (
    <span className="ml-1 flex items-center justify-center w-[18px] h-[18px] shrink-0 text-[var(--color-foreground-tertiary)]">
      {icon}
    </span>
  ) : null;

  return (
    <FeatureVisible id="sidebar.rowRefresh" fallback={spinnerOnly}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        title={busy ? undefined : label}
        data-testid={`tree-refresh-${rowId}`}
        data-busy={busy || undefined}
        className={cn(
          'ml-1 flex items-center justify-center w-[18px] h-[18px] shrink-0 rounded-sm transition-opacity text-[var(--color-foreground-tertiary)]',
          busy
            ? 'opacity-100 cursor-default'
            : 'opacity-0 group-hover:opacity-100 group-data-[keyboard-focused]:opacity-100 hover:text-[var(--color-foreground)] hover:bg-hover'
        )}
        onClick={(e) => {
          e.stopPropagation();
          if (!busy) onRefresh();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {icon}
      </button>
    </FeatureVisible>
  );
}

/**
 * A status line's label: its text, then its reason. The whole line is also its tooltip.
 */
export function StatusLabel({ parentId, line }: { parentId: string; line: StatusLine }) {
  const tooltip = line.detail ? `${line.text} ${line.detail}` : line.text;
  return (
    <span title={tooltip} data-testid={`tree-status-${parentId}`}>
      <span
        className={
          line.kind === 'error'
            ? 'text-[var(--color-error)]'
            : 'text-[var(--color-foreground-secondary)]'
        }
      >
        {line.text}
      </span>
      {line.detail && (
        <span className="text-[var(--color-foreground-secondary)]"> · {line.detail}</span>
      )}
    </span>
  );
}

/** A failed list's status line icon. */
export function renderStatusErrorIcon() {
  return <ErrorIcon size={14} color="var(--color-error)" aria-hidden="true" />;
}

/**
 * A status line's actions, drawn as links. They are mouse shortcuts for Enter on the row, out of
 * the tab order like the refresh button.
 */
export function StatusLinks({ actions }: { actions: StatusLine['actions'] }) {
  return (
    <span className="ml-2 flex items-center gap-2 shrink-0">
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          title={action.title}
          className="whitespace-nowrap text-[var(--color-foreground)] underline decoration-[var(--color-border-hover)] underline-offset-2 hover:decoration-[var(--color-foreground)]"
          onClick={(e) => {
            e.stopPropagation();
            action.run();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {action.label}
        </button>
      ))}
    </span>
  );
}
