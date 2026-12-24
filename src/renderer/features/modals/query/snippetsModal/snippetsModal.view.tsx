import type { DragEndEvent } from '@dnd-kit/core';
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import type { SnippetsModalController as Controller } from '@renderer/features/modals/query/snippetsModal/snippetsModal.types';
import { Input } from '@renderer/primitives/form/input';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo, useCallback } from 'react';
import {
  MdAdd,
  MdDelete,
  MdDragIndicator,
  MdRestartAlt,
  MdStar,
  MdStarOutline
} from 'react-icons/md';

/** The list/detail split bounds. Shared by the drag and the keyboard handler so they cannot drift. */
const SPLIT_MIN_PERCENT = 25;
const SPLIT_MAX_PERCENT = 55;

export const SnippetsModalView = memo(function SnippetsModalView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (over && active.id !== over.id) {
        ctrl.handleDragEnd(active.id as string, over.id as string);
      }
    },
    [ctrl.handleDragEnd]
  );

  const handleSplitDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startPercent = ctrl.split.splitPercent;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const container = ctrl.split.splitContainerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const delta = moveEvent.clientX - startX;
        const deltaPercent = (delta / rect.width) * 100;
        const next = Math.min(
          SPLIT_MAX_PERCENT,
          Math.max(SPLIT_MIN_PERCENT, startPercent + deltaPercent)
        );
        ctrl.split.setSplitPercent(next);
      };

      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [ctrl.split]
  );

  // The keyboard half of the splitter, mirroring the TreeView's key-column handle: arrows nudge,
  // Shift jumps, Home and End go to the two ends of the same 25-55% clamp the drag uses. Without
  // it the divider is a tab stop that does nothing.
  const handleSplitKey = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 5 : 1;
      let next: number | null = null;
      if (e.key === 'ArrowLeft') next = ctrl.split.splitPercent - step;
      else if (e.key === 'ArrowRight') next = ctrl.split.splitPercent + step;
      else if (e.key === 'Home') next = SPLIT_MIN_PERCENT;
      else if (e.key === 'End') next = SPLIT_MAX_PERCENT;
      if (next === null) return;
      e.preventDefault();
      ctrl.split.setSplitPercent(
        Math.min(SPLIT_MAX_PERCENT, Math.max(SPLIT_MIN_PERCENT, Math.round(next)))
      );
    },
    [ctrl.split]
  );

  if (ctrl.isLoading) {
    return (
      <Modal title="Snippets" size="lg" fullHeight>
        <div className="p-6 text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
          Loading...
        </div>
      </Modal>
    );
  }

  const snippetIds = ctrl.snippets.map((s) => s.id);

  return (
    <Modal title="Snippets" size="lg" fullHeight>
      <div className="flex flex-col h-full min-h-0 overflow-hidden">
        {/*
          Toolbar. It wraps: in a narrow window the buttons go under the hint. On one line the
          hint's `{{collectionName}}`, which cannot break, and the two buttons overflow a 280px
          window.
        */}
        <div
          className="px-4 py-2 border-b flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 shrink-0"
          style={{ borderColor: 'var(--color-border)' }}
          data-testid="snippets-toolbar"
        >
          <p className="text-xs min-w-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Use{' '}
            <code
              className="px-1 py-0.5 rounded"
              style={{ backgroundColor: 'var(--color-background-secondary)' }}
            >
              {'{{collectionName}}'}
            </code>{' '}
            as a placeholder. Star marks the default query.
          </p>
          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            <button
              type="button"
              onClick={ctrl.handleAdd}
              className="flex items-center gap-1 text-11 px-2 py-1 rounded transition-colors cursor-pointer"
              style={{
                backgroundColor: 'var(--color-action)',
                color: 'var(--color-action-text)'
              }}
            >
              <MdAdd size={14} />
              Add
            </button>
            <button
              type="button"
              onClick={ctrl.handleResetToDefaults}
              className="flex items-center gap-1 text-11 px-2 py-1 rounded transition-colors cursor-pointer bg-transparent text-foreground-tertiary hover:bg-hover hover:text-foreground-secondary"
            >
              <MdRestartAlt size={14} />
              Restore Defaults
            </button>
          </div>
        </div>

        <div ref={ctrl.split.splitContainerRef} className="flex flex-1 min-h-0 overflow-hidden">
          <div
            className="flex flex-col min-h-0 overflow-hidden shrink-0 border-r"
            style={{
              width: `${ctrl.split.splitPercent}%`,
              borderRightColor: 'var(--color-border)'
            }}
          >
            <div className="flex-1 min-h-0 overflow-y-auto">
              {ctrl.snippets.length === 0 ? (
                <div
                  className="px-4 py-12 text-center text-xs"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  No snippets. Click "Add" or "Restore Defaults".
                </div>
              ) : (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleDragEnd}
                >
                  <SortableContext items={snippetIds} strategy={verticalListSortingStrategy}>
                    {ctrl.snippets.map((snippet) => (
                      <SortableSnippetRow
                        key={snippet.id}
                        snippet={snippet}
                        isSelected={ctrl.selectedId === snippet.id}
                        onSelect={ctrl.handleSelect}
                        onSetDefault={ctrl.handleSetDefault}
                        onRemove={ctrl.handleRemove}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              )}
            </div>
          </div>

          {/* Resize handle — the same ARIA splitter as the TreeView's key-column divider: a
              focusable role="separator" that reports its own value, so a screen reader can say
              where the split is and the arrows can move it. */}
          {/* biome-ignore lint/a11y/useSemanticElements: a FOCUSABLE separator is an ARIA window-splitter widget -- it reports a value and moves with the arrow keys. The rule suggests an hr element, which is a thematic break: it carries no value semantics and is not a control. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize snippet list"
            aria-valuenow={Math.round(ctrl.split.splitPercent)}
            aria-valuemin={SPLIT_MIN_PERCENT}
            aria-valuemax={SPLIT_MAX_PERCENT}
            tabIndex={0}
            data-own-focus-ring
            className="shrink-0 cursor-col-resize flex items-center justify-center hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-primary)]"
            style={{ width: '6px' }}
            onMouseDown={handleSplitDragStart}
            onKeyDown={handleSplitKey}
          />

          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            {ctrl.selectedSnippet ? (
              <EditPanel
                editForm={ctrl.editForm}
                isDefaultQuery={ctrl.selectedSnippet.isDefaultQuery}
                onUpdateEditForm={ctrl.handleUpdateEditForm}
              />
            ) : (
              <div
                className="flex-1 flex items-center justify-center text-xs"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                Select a snippet to edit
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
});

const SortableSnippetRow = memo(function SortableSnippetRow({
  snippet,
  isSelected,
  onSelect,
  onSetDefault,
  onRemove
}: {
  snippet: { id: string; name: string; description: string; isDefaultQuery: boolean };
  isSelected: boolean;
  onSelect: (id: string) => void;
  onSetDefault: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const canDelete = !snippet.isDefaultQuery;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: snippet.id
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  };

  // Four controls in a row, all siblings: the select affordance is the name button rather than the
  // row, because a <button> may not contain the drag handle, the star and the delete button. That
  // is also what removes the three `e.stopPropagation()` guards those three would otherwise need to
  // escape the row's own onClick — the same shape as `sidebar/components/sectionHeader.tsx`.
  //
  // The selected and hover backgrounds are classes, not inline style. They have to be: an inline
  // background beats any `hover:` rule, so writing `currentTarget.style.backgroundColor` on
  // mouseenter — or even leaving the base colour inline — makes the class dead.
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-center gap-1.5 px-2 py-2 group border-b border-border ${
        isSelected
          ? 'bg-hover'
          : 'bg-background-tertiary hover:bg-[color-mix(in_srgb,var(--color-hover)_50%,transparent)]'
      }`}
    >
      {/* Drag handle — a real button so dnd-kit's own keyboard sensor has something to focus */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${snippet.name}`}
        className="flex-shrink-0 cursor-grab active:cursor-grabbing p-0.5 rounded text-foreground-tertiary"
      >
        <MdDragIndicator size={14} />
      </button>

      <button
        type="button"
        onClick={() => onSetDefault(snippet.id)}
        title={snippet.isDefaultQuery ? 'Default query' : 'Set as default query'}
        aria-pressed={snippet.isDefaultQuery}
        className="flex-shrink-0 cursor-pointer"
        style={{
          color: snippet.isDefaultQuery
            ? 'var(--color-warning)'
            : 'var(--color-foreground-tertiary)'
        }}
      >
        {snippet.isDefaultQuery ? <MdStar size={14} /> : <MdStarOutline size={14} />}
      </button>

      <button
        type="button"
        onClick={() => onSelect(snippet.id)}
        aria-current={isSelected}
        className="flex-1 min-w-0 text-left cursor-pointer"
      >
        {/* `title` on both, because both truncate. A snippet's description is the only thing
            telling these apart, and a clipped one leaves nothing to hover. */}
        <div
          className="text-xs font-medium truncate"
          title={snippet.name}
          style={{ color: 'var(--color-foreground)' }}
        >
          {snippet.name}
        </div>
        {snippet.description && (
          <div
            className="text-10 truncate"
            title={snippet.description}
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {snippet.description}
          </div>
        )}
      </button>

      {canDelete && (
        <button
          type="button"
          onClick={() => onRemove(snippet.id)}
          title="Remove"
          className="p-1 rounded transition-colors cursor-pointer opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex-shrink-0 text-foreground-tertiary hover:text-error hover:bg-hover"
        >
          <MdDelete size={14} />
        </button>
      )}
    </div>
  );
});

const EditPanel = memo(function EditPanel({
  editForm,
  isDefaultQuery,
  onUpdateEditForm
}: {
  editForm: { name: string; description: string; code: string };
  isDefaultQuery: boolean;
  onUpdateEditForm: (field: 'name' | 'description' | 'code', value: string) => void;
}) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <div
        className="px-4 py-3 border-b shrink-0 space-y-2"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <div className="flex items-center gap-2">
          {/* A NAME field, not a search box: the primitive's `sm` size. */}
          <Input
            value={editForm.name}
            onChange={(e) => onUpdateEditForm('name', e.target.value)}
            placeholder="Name"
            aria-label="Snippet name"
            inputSize="sm"
            className="font-medium"
            wrapperClassName="flex-1 min-w-0"
          />
          {isDefaultQuery && (
            <span
              className="text-10 px-1.5 py-0.5 rounded shrink-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-warning) 15%, transparent)',
                color: 'var(--color-warning)'
              }}
            >
              Default Query
            </span>
          )}
        </div>
        {/* The same primitive as the name above, with a focus ring and an accessible name. */}
        <Input
          value={editForm.description}
          onChange={(e) => onUpdateEditForm('description', e.target.value)}
          placeholder="Description (optional)"
          aria-label="Snippet description"
          inputSize="sm"
        />
      </div>

      <div className="flex-1 min-h-0">
        <LazyMonacoViewer
          value={editForm.code}
          language="javascript"
          readOnly={false}
          onChange={(value) => onUpdateEditForm('code', value)}
          height="100%"
        />
      </div>
    </div>
  );
});
