import { Menu, type MenuItem } from '@renderer/components/menu';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { useRef, useState } from 'react';
import {
  MdExpandMore,
  MdMoreHoriz,
  MdPlayArrow,
  MdStop,
  MdVisibility,
  MdVisibilityOff
} from 'react-icons/md';
import { AddStageMenu } from '../addStageMenu';

/**
 * The controls at the end of a stage row: Run to here, Skip, the stage menu, and the fold. While
 * the row's own preview runs, Stop takes Run's place.
 *
 * Run and Skip are the two a user reaches for while building, so they stay on the row at full
 * colour. The rest (insert, duplicate, move, remove) are named items in the stage menu, which is
 * also the keyboard route to inserting a stage.
 */
export function StageRowActions({
  stage,
  index,
  totalStages,
  isRunning,
  isCompact,
  isWriteProtected,
  serverVersion,
  onRun,
  onStop,
  onToggleEnabled,
  onToggleCollapsed,
  onDuplicate,
  onRemove,
  onMove,
  onAddStageAt,
  onEditAsCode
}: {
  stage: PipelineStage;
  index: number;
  totalStages: number;
  isRunning: boolean;
  /** A narrow list: Run keeps its icon and drops its words. */
  isCompact?: boolean;
  isWriteProtected?: boolean;
  serverVersion?: string;
  onRun: () => void;
  /** Given while this row's preview runs. */
  onStop?: () => void;
  onToggleEnabled: () => void;
  onToggleCollapsed: () => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onAddStageAt: (operator: string, index: number) => void;
  /** Given only for a stage too nested for a row, which the menu then offers to open as code. */
  onEditAsCode?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  /** Where the stage picker will insert, while it is open. */
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  const items: MenuItem[] = [
    { id: 'insert-above', label: 'Insert Stage Above', onClick: () => setInsertAt(index) },
    { id: 'insert-below', label: 'Insert Stage Below', onClick: () => setInsertAt(index + 1) },
    { id: 'sep-1', label: '', separator: true },
    { id: 'duplicate', label: 'Duplicate', onClick: () => onDuplicate(stage.id) },
    {
      id: 'move-up',
      label: 'Move Up',
      disabled: index === 0,
      onClick: () => onMove(stage.id, 'up')
    },
    {
      id: 'move-down',
      label: 'Move Down',
      disabled: index === totalStages - 1,
      onClick: () => onMove(stage.id, 'down')
    },
    ...(onEditAsCode
      ? [
          { id: 'sep-code', label: '', separator: true },
          { id: 'edit-as-code', label: 'Edit in Code Editor', onClick: onEditAsCode }
        ]
      : []),
    { id: 'sep-2', label: '', separator: true },
    { id: 'remove', label: 'Remove', danger: true, onClick: () => onRemove(stage.id) }
  ];

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {onStop ? (
        <ToolbarButton
          onClick={onStop}
          title="Stop this preview"
          aria-label="Stop preview"
          data-testid={`agg-stage-stop-${index}`}
        >
          <MdStop size={13} aria-hidden="true" className="text-error" />
          {!isCompact && <span className="stage-run-label text-10 font-medium">Stop</span>}
        </ToolbarButton>
      ) : (
        <ToolbarButton
          onClick={onRun}
          disabled={isRunning || !stage.enabled}
          title="Run pipeline up to this stage"
          aria-label="Run to here"
          data-testid={`agg-stage-run-to-here-${index}`}
        >
          {/* Primary on the icon: it is what happens next. A disabled Run takes the disabled tier. */}
          <MdPlayArrow
            size={13}
            aria-hidden="true"
            className={isRunning || !stage.enabled ? undefined : 'text-primary'}
          />
          {!isCompact && <span className="stage-run-label text-10 font-medium">Run to here</span>}
        </ToolbarButton>
      )}
      <ToolbarButton
        onClick={onToggleEnabled}
        aria-pressed={!stage.enabled}
        title={stage.enabled ? 'Skip this stage' : 'Include this stage'}
        aria-label="Skip stage"
        data-testid={`agg-stage-toggle-${index}`}
      >
        {stage.enabled ? (
          <MdVisibility size={14} aria-hidden="true" />
        ) : (
          <MdVisibilityOff size={14} aria-hidden="true" />
        )}
      </ToolbarButton>
      <ToolbarButton
        ref={moreRef}
        onClick={() => setMenuOpen((v) => !v)}
        title="Stage actions"
        aria-label="Stage actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-testid={`agg-stage-menu-${index}`}
      >
        <MdMoreHoriz size={15} aria-hidden="true" />
      </ToolbarButton>
      <Menu
        items={items}
        anchorEl={moreRef.current}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        portal={true}
        minWidth={180}
      />
      <AddStageMenu
        variant="none"
        open={insertAt !== null}
        onOpenChange={(open) => {
          if (!open) setInsertAt(null);
        }}
        anchorRef={moreRef}
        onAdd={(operator) => {
          if (insertAt !== null) onAddStageAt(operator, insertAt);
        }}
        isWriteProtected={isWriteProtected}
        serverVersion={serverVersion}
      />
      <ToolbarButton
        onClick={onToggleCollapsed}
        aria-expanded={!stage.collapsed}
        title={stage.collapsed ? 'Expand stage' : 'Collapse stage'}
        aria-label={stage.collapsed ? 'Expand stage' : 'Collapse stage'}
        data-testid={`agg-stage-collapse-${index}`}
      >
        <MdExpandMore
          size={16}
          aria-hidden="true"
          style={{
            transform: stage.collapsed ? 'rotate(-90deg)' : undefined,
            transition: 'transform 0.2s'
          }}
        />
      </ToolbarButton>
    </div>
  );
}
