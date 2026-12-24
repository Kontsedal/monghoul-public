import { menuItemClasses } from '@renderer/components/menu/menuItemStyles';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import type {
  ExportResultDropdownController,
  ExportScope,
  ExportTarget
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { cn } from '@renderer/utils/cn';
import { memo, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
/**
 * One glyph per format, and they have to be told apart at 15px. Braces say JSON, the table keeps
 * its columns for CSV, Excel wears Remix's spreadsheet-file mark, and TSV is the tab key.
 */
import {
  MdTableChart as CSVIcon,
  MdFileDownload as DownloadIcon,
  MdDataObject as JSONIcon,
  MdKeyboardTab as TSVIcon
} from 'react-icons/md';
import { RiFileExcel2Line as ExcelIcon } from 'react-icons/ri';

/**
 * One row of the menu. Extends the controller's `ExportTarget` (`format` + `label`) with
 * the fields only this list and its rows use — the icon above all, which is why this
 * shape is declared here rather than beside the controller.
 */
interface ExportOption extends ExportTarget {
  /**
   * The row's tooltip, per scope, because the two scopes write JSON differently (`FEATURES.md`
   * § 5.8). The extension on the row already names the file type.
   */
  description: Record<ExportScope | 'sql' | 'sqlAll' | 'redis', string>;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  extension: string;
}

const EXPORT_OPTIONS: ExportOption[] = [
  {
    format: 'json',
    label: 'JSON',
    // Only the all-matching scope writes Extended JSON. The loaded scope unwraps every type
    // wrapper into a plain value.
    description: {
      loaded: 'Plain JSON in one indented array, with ObjectId and Date values written as strings',
      all: 'Relaxed Extended JSON, one document per line',
      sql: 'The columns, the rows and the completeness, with each value as its exact text',
      sqlAll: 'One object per row in an array, with each value as its exact text',
      redis: 'The reply with each kind, byte strings in base64 and numbers as exact text'
    },
    icon: JSONIcon,
    extension: 'json'
  },
  {
    format: 'csv',
    label: 'CSV',
    description: {
      loaded: 'Comma-separated values',
      all: 'Comma-separated values',
      sql: 'Comma-separated values, with each value as its exact text',
      sqlAll: 'Comma-separated values, with each value as its exact text',
      redis: 'Comma-separated entry and value columns, with each value as its exact text'
    },
    icon: CSVIcon,
    extension: 'csv'
  },
  {
    // CSV with a tab between the fields: a paste into a spreadsheet splits on the tabs.
    format: 'tsv',
    label: 'TSV',
    description: {
      loaded: 'Tab-separated values',
      all: 'Tab-separated values',
      sql: 'Tab-separated values, with each value as its exact text',
      sqlAll: 'Tab-separated values, with each value as its exact text',
      redis: 'Tab-separated entry and value columns, with each value as its exact text'
    },
    icon: TSVIcon,
    extension: 'tsv'
  },
  {
    format: 'excel',
    label: 'Excel',
    description: {
      loaded: 'XLSX spreadsheet',
      all: 'XLSX spreadsheet',
      sql: 'XLSX spreadsheet; a number Excel cannot hold to every digit is text',
      sqlAll:
        'XLSX spreadsheet, at most 1,048,575 rows; a number Excel cannot hold to every digit is text',
      redis: 'XLSX spreadsheet of the entry and value columns'
    },
    icon: ExcelIcon,
    extension: 'xlsx'
  }
];

const Spinner = ({ className }: { className: string }) => (
  <svg
    aria-hidden="true"
    className={cn('animate-spin motion-reduce:animate-none', className)}
    xmlns="http://www.w3.org/2000/svg"
    fill="none"
    viewBox="0 0 24 24"
  >
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
    <path
      className="opacity-75"
      fill="currentColor"
      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
    />
  </svg>
);

/** The format rows, in order, for the arrow keys. */
const formatRows = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-export-format]'));

/**
 * The export menu: pick a scope, then a format. The scope is a `SegmentedGroup`, the line under it
 * says what the scope writes, and the format rows (`menuItemClasses`) appear once. The surface is
 * the popover surface with no title band.
 *
 * Focus moves to the first format row on open, because the menu is portaled to the end of the body.
 * Up and Down walk the rows; Tab past either end and Escape close it (the bridge's listener) and
 * return focus to the trigger.
 */
export const ExportResultDropdownView = memo(function ExportResultDropdownView({
  controller,
  compact = false
}: {
  controller: ExportResultDropdownController;
  /** A small result panel: the trigger is the icon alone, named by its label and tooltip. */
  compact?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const handleTriggerRef = useCallback(
    (el: HTMLButtonElement | null) => {
      triggerRef.current = el;
      controller.registerTriggerRef(el);
    },
    [controller.registerTriggerRef]
  );

  const handleMenuRef = useCallback(
    (el: HTMLDivElement | null) => {
      menuRef.current = el;
      controller.registerMenuRef(el);
    },
    [controller.registerMenuRef]
  );

  const handleToggle = useCallback(() => {
    if (controller.isDisabled || controller.isExporting) return;
    if (controller.isOpen) {
      controller.onClose();
    } else if (triggerRef.current) {
      controller.onOpen(triggerRef.current.getBoundingClientRect());
    }
  }, [
    controller.isDisabled,
    controller.isExporting,
    controller.isOpen,
    controller.onClose,
    controller.onOpen
  ]);

  const menuShown = controller.isOpen && !controller.isDisabled && !controller.isExporting;

  // Focus goes into the menu when it opens, and back to the trigger when it closes. It goes back
  // only when it would otherwise be lost: a click on another control keeps the focus it took.
  useEffect(() => {
    if (!menuShown) return;
    const frame = requestAnimationFrame(() => {
      if (menuRef.current) formatRows(menuRef.current)[0]?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const active = document.activeElement;
      if (!active || active === document.body) triggerRef.current?.focus();
    };
  }, [menuShown]);

  // Up and Down walk the rows, and wrap. They stay on the rows: on the scope group the same keys
  // belong to its radios. Tab and Escape are the bridge's, on the document, as `Menu` does it.
  const handleRowKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    const rows = formatRows(menu);
    const at = rows.indexOf(e.currentTarget);
    const next =
      e.key === 'ArrowDown'
        ? (at + 1) % rows.length
        : e.key === 'ArrowUp'
          ? (at - 1 + rows.length) % rows.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? rows.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    rows[next]?.focus();
  }, []);

  return (
    <>
      <ToolbarButton
        ref={handleTriggerRef}
        data-testid="result-export-btn"
        onClick={handleToggle}
        aria-haspopup="dialog"
        aria-expanded={menuShown}
        disabled={controller.isDisabled || controller.isExporting}
        title={controller.isDisabled ? 'No results to export' : 'Export results'}
        {...(compact ? { 'aria-label': 'Export results' } : {})}
        // `ToolbarButton`'s own recipe is `py-1 leading-none`, which is right for icon-only
        // buttons and wrong for the one labelled button in this header. Beside the view tabs
        // (`px-1.5 py-0.5 text-11`, line-height 1.5) it would draw a taller hover rectangle that
        // starts higher. Same two utilities as the tabs.
        className="py-0.5 leading-normal"
      >
        {controller.isExporting ? <Spinner className="h-3.5 w-3.5" /> : <DownloadIcon size={14} />}
        {!compact && (
          <span className="text-11 font-medium">
            {controller.isExporting ? 'Exporting...' : 'Export'}
          </span>
        )}
      </ToolbarButton>

      {menuShown &&
        createPortal(
          <div
            ref={handleMenuRef}
            role="dialog"
            aria-label="Export results"
            // `--z-dropdown` clears the window-fullscreen result at `--z-fullscreen`, which
            // is portalled to body in resultViewer.view.tsx. The surface is `Menu`'s, class for
            // class, and it scrolls the way `Menu` does when the window is too short for it
            // (`menuPos.maxHeight`).
            className="fixed z-dropdown w-64 rounded-lg border overflow-y-auto overflow-x-hidden bg-background-tertiary border-border text-foreground backdrop-blur-sm"
            style={controller.menuPos}
          >
            {/* Scope: which documents a format row will write, and the line that says so. A Redis
                reply has no next page, so it has one scope and no toggle. */}
            <div className="px-2 pt-2 pb-1.5">
              {controller.isRedis ? null : (
                <SegmentedGroup<ExportScope>
                  options={[
                    { key: 'loaded', label: controller.loadedLabel },
                    {
                      key: 'all',
                      label: controller.isSql ? 'All rows' : 'All matching',
                      disabled: !controller.canExportAll,
                      description: controller.allTooltip
                    }
                  ]}
                  value={controller.scope}
                  onChange={controller.onScopeChange}
                  size="xs"
                  fill
                  ariaLabel="Documents to export"
                  testIdPrefix="export-scope"
                />
              )}
              <p
                className={`${controller.isRedis ? '' : 'mt-1.5 '}px-0.5 text-11 leading-snug text-foreground-tertiary`}
                data-testid="export-scope-hint"
              >
                {controller.scopeHint}
              </p>
            </div>

            <hr className="border-0 h-px mx-2 bg-border" />

            <div className="py-1" data-testid="export-format-list">
              {/* A reply with no table offers JSON only. */}
              {EXPORT_OPTIONS.filter(
                (option) =>
                  controller.formats === null || controller.formats.includes(option.format)
              ).map((option) => (
                <ExportOptionRow
                  key={option.format}
                  option={option}
                  scope={
                    controller.isRedis
                      ? 'redis'
                      : controller.isSql
                        ? controller.scope === 'all'
                          ? 'sqlAll'
                          : 'sql'
                        : controller.scope
                  }
                  onKeyDown={handleRowKeyDown}
                  onPick={() => controller.onExport(option)}
                />
              ))}
            </div>
          </div>,
          document.body
        )}
    </>
  );
});

function ExportOptionRow({
  option,
  scope,
  onPick,
  onKeyDown
}: {
  option: ExportOption;
  scope: ExportScope | 'sql' | 'sqlAll' | 'redis';
  onPick: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const Icon = option.icon;

  return (
    <button
      type="button"
      data-export-format={option.format}
      onClick={onPick}
      onKeyDown={onKeyDown}
      title={option.description[scope]}
      className={cn(menuItemClasses({ id: option.format, label: option.label }), 'px-2 py-1.5')}
      // `Menu`'s row width: the recipe's `mx-0.5` insets the hover ground from the surface's edge.
      style={{ width: 'calc(100% - 4px)' }}
    >
      <span
        className="shrink-0 w-4 h-4 flex items-center justify-center text-foreground-tertiary"
        aria-hidden="true"
      >
        <Icon size={15} />
      </span>
      <span className="flex-1 text-left truncate font-medium">{option.label}</span>
      <span className="shrink-0 text-11 font-mono tracking-tight text-foreground-tertiary">
        .{option.extension}
      </span>
    </button>
  );
}
