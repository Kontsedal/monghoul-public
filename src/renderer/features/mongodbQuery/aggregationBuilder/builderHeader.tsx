import { Menu, type MenuItem } from '@renderer/components/menu';
import { anchorPosition, type CalculatedPosition } from '@renderer/components/menu/menuPosition';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import type { AggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import { formatChord } from '@renderer/keybindings/chord';
import { Badge } from '@renderer/primitives/display/badge';
import { Input } from '@renderer/primitives/form/input';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { Select } from '@renderer/primitives/form/select';
import { Switch } from '@renderer/primitives/form/switch';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MdExpandMore,
  MdLock,
  MdMoreHoriz,
  MdRedo,
  MdScience,
  MdUndo,
  MdVerticalSplit
} from 'react-icons/md';

// The undo/redo listener in the bridge fires on `metaKey || ctrlKey`, so both platforms have
// the gesture. `formatChord` folds `mod` to the platform's primary modifier and puts the macOS
// symbols in Apple's order.
const UNDO_HINT = formatChord('mod+KeyZ');
const REDO_HINT = formatChord('mod+shift+KeyZ');

/** "4 stages", or "3 enabled · 1 skipped" once one is skipped. */
function stageCountLabel(enabled: number, total: number): string {
  const skipped = total - enabled;
  if (skipped === 0) return `${total} ${total === 1 ? 'stage' : 'stages'}`;
  return `${enabled} enabled · ${skipped} skipped`;
}

/**
 * The two preview settings, behind one button whose label says both states.
 *
 * The panel is portaled and placed by `anchorPosition`, as `Menu` is. Inside the header it would
 * be cut off by the builder's `overflow-hidden` edge when the header wraps.
 */
function PreviewSettings({
  sampleLimit,
  onSampleLimitToggle,
  autoPreview,
  onAutoPreviewToggle,
  isCompact
}: Pick<
  AggregationBuilderController,
  'sampleLimit' | 'onSampleLimitToggle' | 'autoPreview' | 'onAutoPreviewToggle'
> & { isCompact: boolean }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CalculatedPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const place = () => {
      if (!buttonRef.current || !panelRef.current) return;
      const button = buttonRef.current.getBoundingClientRect();
      const panel = panelRef.current.getBoundingClientRect();
      const below = { vertical: 'bottom', horizontal: 'right' } as const;
      const fromTop = { vertical: 'top', horizontal: 'right' } as const;
      // Right edges aligned, as the header's other menus open. When the button has wrapped to
      // the left and that does not fit, the panel opens rightwards from the button's left edge
      // instead of jumping to the window's edge.
      const rightAligned = anchorPosition(button, panel, below, fromTop);
      setPosition(
        rightAligned.left === undefined
          ? rightAligned
          : anchorPosition(
              button,
              panel,
              { ...below, horizontal: 'left' },
              { ...fromTop, horizontal: 'left' }
            )
      );
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const state = `${sampleLimit ? 'Cap 20' : 'No cap'}${autoPreview ? ' · Auto' : ''}`;

  return (
    <div className="relative">
      <ToolbarButton
        ref={buttonRef}
        onClick={() => setOpen((v) => !v)}
        title={`Preview settings: ${state}`}
        aria-label={`Preview settings, ${state}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="agg-preview-settings"
      >
        <MdScience size={13} aria-hidden="true" />
        {!isCompact && <span className="builder-label text-10 font-medium">{state}</span>}
        <MdExpandMore size={12} aria-hidden="true" />
      </ToolbarButton>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Preview settings"
            className="fixed mt-1 w-[272px] border rounded-lg overflow-hidden"
            style={{
              ...(position ?? { top: 0, left: 0 }),
              // Hidden for the one layout pass before the panel has been measured.
              visibility: position ? undefined : 'hidden',
              zIndex: 'var(--z-popover)',
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)'
            }}
          >
            <div className="px-3 py-2.5 flex flex-col gap-3">
              <Switch
                checked={sampleLimit}
                onChange={() => onSampleLimitToggle()}
                label="Output cap"
                description="Adds $limit: 20 at the end of a preview. The server still runs the stages before it."
                size="sm"
                data-testid="agg-output-cap-switch"
              />
              <Switch
                checked={autoPreview}
                onChange={() => onAutoPreviewToggle()}
                label="Auto preview"
                description="Runs a stage's preview 1.5 s after you stop typing in it. It skips a pipeline that writes with $out or $merge."
                size="sm"
                data-testid="agg-auto-preview-switch"
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

/** The builder's one header row: what the pipeline runs on, its state, and what acts on all of it. */
export function BuilderHeader({
  controller,
  isCompact
}: {
  controller: AggregationBuilderController;
  isCompact: boolean;
}) {
  const {
    collectionName,
    onCollectionChange,
    collectionOptions,
    stages,
    enabledCount,
    onCollapseAll,
    onExpandAll,
    onEnableAll,
    onDisableAll,
    onClearAll,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    autoPreview,
    onAutoPreviewToggle,
    sampleLimit,
    onSampleLimitToggle,
    showCodePanel,
    onCodePanelToggle,
    stageSearch,
    onStageSearchChange,
    matchingStageIds,
    isWriteProtected,
    hasDestructiveStages
  } = controller;

  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  /** The filter field's own open state, so deleting the last character does not unmount it. */
  const [filterOpen, setFilterOpen] = useState(stageSearch.trim() !== '');
  const allEnabled = enabledCount === stages.length;

  const closeFilter = () => {
    onStageSearchChange('');
    setFilterOpen(false);
    moreRef.current?.focus();
  };

  const menuItems: MenuItem[] = [
    { id: 'expand', label: 'Expand All Stages', onClick: onExpandAll },
    { id: 'collapse', label: 'Collapse All Stages', onClick: onCollapseAll },
    {
      id: 'enable',
      label: allEnabled ? 'Skip All Stages' : 'Include All Stages',
      onClick: allEnabled ? onDisableAll : onEnableAll
    },
    // From four stages, where scanning the list by eye stops being quick.
    ...(stages.length > 3
      ? [{ id: 'filter', label: 'Filter Stages', onClick: () => setFilterOpen(true) }]
      : []),
    { id: 'sep', label: '', separator: true },
    { id: 'clear', label: 'Clear Pipeline', danger: true, onClick: onClearAll }
  ];

  return (
    <div
      className="builder-header flex items-center gap-2 px-3 py-1.5 border-b shrink-0 flex-wrap"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor: 'var(--color-border)'
      }}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {!isCompact && (
          <span
            className="builder-label text-11 font-medium shrink-0"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            Collection
          </span>
        )}
        {collectionOptions.length > 0 ? (
          <div className={`min-w-0 ${isCompact ? 'w-[120px]' : 'w-[180px]'}`}>
            <Select
              aria-label="Collection"
              options={collectionOptions}
              value={collectionName}
              onChange={onCollectionChange}
              placeholder="Select collection"
              selectSize="xs"
              searchable
              data-testid="agg-collection-selector"
            />
          </div>
        ) : (
          <Input
            aria-label="Collection"
            value={collectionName}
            onChange={(e) => onCollectionChange(e.target.value)}
            placeholder="collection name"
            inputSize="xs"
            wrapperClassName={`min-w-0 ${isCompact ? 'w-[120px]' : 'w-[180px]'}`}
          />
        )}
      </div>

      {!isCompact && stages.length > 0 && (
        <span
          className="builder-stats text-11 whitespace-nowrap"
          style={{ color: 'var(--color-foreground-secondary)' }}
          data-testid="agg-stage-count"
        >
          {stageCountLabel(enabledCount, stages.length)}
        </span>
      )}

      {hasDestructiveStages && isWriteProtected && (
        <Badge
          variant="warning"
          icon={<MdLock size={10} aria-hidden="true" />}
          title="This pipeline writes into a write-protected target. A preview that includes the writing stage asks first."
        >
          {isCompact ? 'Protected' : 'Write-protected'}
        </Badge>
      )}

      {filterOpen && (
        <SearchInput
          aria-label="Filter stages"
          value={stageSearch}
          onChange={(e) => onStageSearchChange(e.target.value)}
          onClear={closeFilter}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              closeFilter();
            }
          }}
          placeholder="Filter stages"
          searchSize="xs"
          autoFocus
          wrapperClassName="w-[160px]"
          trailing={
            matchingStageIds !== null ? (
              <span
                className="text-10 whitespace-nowrap tabular-nums"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {matchingStageIds.size} of {stages.length}
              </span>
            ) : undefined
          }
        />
      )}

      <div className="flex items-center gap-0.5 ml-auto">
        <ToolbarButton
          onClick={onUndo}
          disabled={!canUndo}
          title={`Undo (${UNDO_HINT})`}
          aria-label="Undo"
          data-testid="agg-undo-btn"
        >
          <MdUndo size={15} aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          onClick={onRedo}
          disabled={!canRedo}
          title={`Redo (${REDO_HINT})`}
          aria-label="Redo"
          data-testid="agg-redo-btn"
        >
          <MdRedo size={15} aria-hidden="true" />
        </ToolbarButton>
      </div>

      <div className="w-px h-4 shrink-0" style={{ backgroundColor: 'var(--color-border)' }} />

      <div className="flex items-center gap-0.5">
        <PreviewSettings
          sampleLimit={sampleLimit}
          onSampleLimitToggle={onSampleLimitToggle}
          autoPreview={autoPreview}
          onAutoPreviewToggle={onAutoPreviewToggle}
          isCompact={isCompact}
        />

        {/* Beside the stages when there is room, and in their place when there is not, so the
            toggle works at every width. */}
        <ToolbarButton
          onClick={onCodePanelToggle}
          active={showCodePanel}
          aria-pressed={showCodePanel}
          title="Show the generated code"
          aria-label="Code panel"
          data-testid="agg-code-toggle"
        >
          <MdVerticalSplit size={13} aria-hidden="true" />
          {!isCompact && <span className="builder-label text-10 font-medium">Code Panel</span>}
        </ToolbarButton>

        {stages.length > 0 && (
          <>
            <ToolbarButton
              ref={moreRef}
              onClick={() => setMenuOpen((v) => !v)}
              title="Pipeline actions"
              aria-label="Pipeline actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              data-testid="agg-pipeline-menu"
            >
              <MdMoreHoriz size={15} aria-hidden="true" />
            </ToolbarButton>
            <Menu
              items={menuItems}
              anchorEl={moreRef.current}
              open={menuOpen}
              onClose={() => setMenuOpen(false)}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              portal={true}
              minWidth={190}
            />
          </>
        )}
      </div>
    </div>
  );
}
