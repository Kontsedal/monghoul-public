/**
 * The SQL grid's editor: the anchored editor's layer over the cell (or the JSON node) under edit,
 * drawn in `ResultGridShell`'s host. It reads the edit's text itself, so a keystroke redraws the
 * layer, not the grid.
 *
 * - The field: `editorFor` picks one line (`InCellEditor`), the text box (`TextBoxField`, also for
 *   JSON), true and false (`BooleanField`), an enum list or a calendar. NULL and DEFAULT show as
 *   the placeholder; typing makes the kind a value.
 * - The toolbar: the type chip when there is a choice, then Cancel and Stage.
 * - Keys: in one line Enter stages, Escape cancels, Tab and Shift+Tab stage and move, Alt+Enter
 *   grows the text box. An open list or calendar takes Escape first. On true and false, T and F
 *   pick. In the text box Enter adds a line and Ctrl+Enter stages. Alt+Down opens the type list.
 * - A refusal shows under the field and Stage stays off until the value changes.
 * - A click elsewhere stages the value; a press on the toolbar, list or calendar does not count.
 * - With Stage edits off the word is Save (`GridEdit.commit`).
 */

import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { CellEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  editorFor,
  inputTypeOf,
  isTextBox
} from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import { SQL_DATE_TEXT, sqlDateCodecOf } from '@renderer/features/sqlQuery/edit/sqlDateText';
import type { NodeEdit } from '@renderer/features/sqlQuery/json/providerQuery.nodeEdit';
import {
  AnchoredEditor,
  type AnchoredEditorProps,
  editHint,
  type LayerRect
} from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import { useCalendarDrop, useEnumDrop } from '@renderer/results/grid/anchoredEditor/layerDrops';
import {
  BooleanField,
  booleanFieldWidth,
  CellFrame,
  TextBoxField
} from '@renderer/results/grid/anchoredEditor/layerFields';
import { type EditCommit, EditToolbar } from '@renderer/results/grid/anchoredEditor/toolbar';
import {
  type LayerPlace,
  useAnchoredLayer
} from '@renderer/results/grid/anchoredEditor/useAnchorRect';
import { InCellEditor } from '@renderer/results/grid/inCellEditor';
import type React from 'react';
import { NodeLayer } from '../json/providerNodeEditor';
import {
  type CellLook,
  refocusField,
  type SqlEditLayerProps,
  STAGE_WORD,
  TEXT_BOX_WIDTH
} from './editLayerParts';
import { cellInputType, cellTypeOptions, KIND_OF } from './sqlEditTypes';

/** The cell under edit in the grid: it carries the edit outline. */
const findEditedCell = (scroller: HTMLElement | null) =>
  scroller?.querySelector('[role="rowgroup"] .tv-cell--editing') ?? null;

/** The node edit of a grid with none, such as a Redis value's. */
const NO_NODE = signal<NodeEdit | null>(null);

/**
 * The layer of the open edit, a cell's or a node's, or nothing. A new target mounts a new one. An
 * engine's adapter draws the same cell layer.
 */
export function SqlEditLayer(props: SqlEditLayerProps): React.JSX.Element | null {
  const open = useValue(props.edit.editing);
  const nodeEdit = props.edit.node;
  const node = useValue(nodeEdit?.editing ?? NO_NODE);
  if (open) {
    return <CellLayer key={`${open.rowIndex}\u0000${open.columnId}`} {...props} open={open} />;
  }
  if (node && nodeEdit) {
    const key = `${node.rowIndex}\u0000${node.columnId}\u0000${node.path}`;
    return <NodeLayer key={key} {...props} node={nodeEdit} open={node} />;
  }
  return null;
}

/** What every editor of a cell takes: the edit, the cell's look, and the layer's place. */
interface CellEditorProps {
  edit: GridEdit;
  /** Stage, or Save while an edit is written at once (Stage edits off). */
  commit: EditCommit;
  onReveal: (() => void) | undefined;
  open: CellEdit;
  look: CellLook;
  isSmall: boolean;
  anchor: LayerRect;
  place: LayerPlace;
}

function CellLayer({
  edit,
  open,
  hostRef,
  scrollerRef,
  lookOf,
  isSmall,
  onReveal
}: SqlEditLayerProps & { open: CellEdit }): React.JSX.Element | null {
  const commit = useValue(edit.commit ?? STAGE_WORD);
  const layer = useAnchoredLayer({
    hostRef,
    scrollerRef,
    findAnchor: () => findEditedCell(scrollerRef.current),
    // A text box grows out of the cell and may move; every other field stays on its cell.
    fixedField: !isTextBox(editorFor(open))
  });
  if (!layer) return null;
  const props: CellEditorProps = {
    edit,
    commit,
    onReveal,
    open,
    look: lookOf(open.columnId),
    isSmall,
    anchor: layer.anchor,
    place: layer.place
  };
  const kind = editorFor(open);
  if (kind === 'boolean') return <BooleanEditor {...props} />;
  if (kind === 'enum') return <EnumEditor {...props} />;
  if (kind === 'date') return <DateEditor {...props} />;
  return <TextEditor {...props} />;
}

/** The keyword a NULL or DEFAULT edit shows as the field's placeholder. */
const keywordOf = (open: CellEdit) =>
  open.kind === 'null' ? 'NULL' : open.kind === 'default' ? 'DEFAULT' : undefined;

/**
 * The layer's props every editor of a cell shares: the place, the refusal, the hint, the click
 * elsewhere, Escape on the toolbar, and the toolbar with the chip, Cancel and Stage.
 */
function cellLayerProps(
  { edit, commit, open, anchor, place, onReveal }: CellEditorProps,
  box: boolean
): Omit<AnchoredEditorProps, 'field'> {
  const options = cellTypeOptions(open);
  const kind = editorFor(open);
  return {
    anchor,
    ...place,
    error: open.error,
    hint: editHint({ commit, multiline: box, typeChoice: options.length > 1 }),
    // A click elsewhere stages, or saves with Stage edits off, for this cell's edit only: a
    // key that already moved or closed it, or a field that grew into the text box, has nothing
    // to stage here.
    onBlurOutside: () => {
      const now = edit.editing.peek();
      const same = now?.rowIndex === open.rowIndex && now.columnId === open.columnId;
      if (same && editorFor(now) === kind) edit.save();
    },
    onEscape: () => edit.cancel(),
    ...(onReveal ? { onReveal } : {}),
    toolbar: (
      <EditToolbar
        commit={commit}
        commitKey={box ? 'Ctrl+Enter' : 'Enter'}
        typeValue={cellInputType(open)}
        typeOptions={options}
        {...(open.toolbarLabel ? { label: open.toolbarLabel } : {})}
        onTypeChange={(type) => {
          edit.setKind(KIND_OF[type] ?? 'value');
          refocusField(place);
        }}
        blocked={open.error !== undefined}
        onCommit={() => edit.save()}
        onCancel={() => edit.cancel()}
      />
    )
  };
}

/** Tab and Shift+Tab in one line: stage, then open the editable cell after or before. */
function tabChain(edit: GridEdit, e: React.KeyboardEvent): boolean {
  if (e.key !== 'Tab') return false;
  e.preventDefault();
  if (e.shiftKey) edit.saveAndPrevious();
  else edit.saveAndNext();
  return true;
}

/** One line in the cell's frame: the field of a text, an enum and a date. */
function OneLine({
  edit,
  open,
  look,
  isSmall,
  ids,
  mono = look.mono,
  placeholder,
  onKey,
  onTyped
}: Pick<CellEditorProps, 'edit' | 'open' | 'look' | 'isSmall'> & {
  ids: { describedBy: string; errorId: string | undefined };
  mono?: boolean;
  /** Shown while the field is empty, when the kind is a value: a date's form. */
  placeholder?: string | undefined;
  /** Keys the editor handles before Tab and the field's own. */
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => boolean;
  /** The user typed in the field. */
  onTyped?: () => void;
}): React.JSX.Element {
  const keyword = keywordOf(open);
  const invalid = open.error !== undefined;
  return (
    <CellFrame small={isSmall} numeric={look.numeric} mono={mono} invalid={invalid}>
      <InCellEditor
        value={keyword ? '' : open.text}
        placeholder={keyword ?? placeholder}
        ariaLabel={`Edit ${open.label}`}
        describedBy={ids.describedBy}
        errorId={ids.errorId}
        invalid={invalid}
        align={look.numeric ? 'right' : 'left'}
        caret={open.caret}
        onChange={(text, caret) => {
          edit.setText(text, caret);
          onTyped?.();
        }}
        onKey={(e) => (onKey?.(e) ?? false) || tabChain(edit, e)}
        onCommit={() => edit.save()}
        onCancel={() => edit.cancel()}
        onGrow={(caret) => edit.expand(caret)}
      />
    </CellFrame>
  );
}

/** A text: one line, or the text box (`area`, and JSON in monospace). */
function TextEditor(props: CellEditorProps): React.JSX.Element {
  const { edit, open, look, anchor, place } = props;
  const kind = editorFor(open);
  const box = isTextBox(kind);
  const keyword = keywordOf(open);
  return (
    <AnchoredEditor
      {...cellLayerProps(props, box)}
      fieldGrows={box}
      {...(box
        ? {
            fieldWidth: Math.min(Math.max(anchor.width, TEXT_BOX_WIDTH), place.maxWidth ?? Infinity)
          }
        : {})}
      field={(ids) =>
        box ? (
          <TextBoxField
            value={keyword ? '' : open.text}
            placeholder={keyword}
            ariaLabel={`Edit ${open.label}`}
            describedBy={ids.describedBy}
            errorId={ids.errorId}
            invalid={open.error !== undefined}
            mono={kind === 'json' || look.mono}
            caret={open.caret}
            onChange={(text) => edit.setText(text)}
            onCommit={() => edit.save()}
            onCancel={() => edit.cancel()}
          />
        ) : (
          <OneLine {...props} ids={ids} />
        )
      }
    />
  );
}

/**
 * True and false as a segmented group. T and F pick, the arrows move, Enter stages, Escape
 * cancels, Tab and Shift+Tab move on. NULL and DEFAULT choose neither; a pick makes a value.
 */
function BooleanEditor(props: CellEditorProps): React.JSX.Element {
  const { edit, open, anchor } = props;
  const pick = (value: boolean) => {
    if (edit.editing.peek()?.kind !== 'boolean') edit.setKind('boolean');
    edit.setText(String(value));
  };
  return (
    <AnchoredEditor
      {...cellLayerProps(props, false)}
      fieldWidth={booleanFieldWidth(anchor.width)}
      onFieldKey={(e) => {
        if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'radio') return false;
        if (tabChain(edit, e)) return true;
        const key = e.key.toLowerCase();
        if (!e.ctrlKey && !e.metaKey && !e.altKey && (key === 't' || key === 'f')) {
          e.preventDefault();
          pick(key === 't');
          return true;
        }
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          if (e.key === 'Enter') edit.save();
          else edit.cancel();
          return true;
        }
        return false;
      }}
      field={() => (
        <BooleanField
          value={open.kind === 'boolean' ? open.text === 'true' : null}
          ariaLabel={`Edit ${open.label}`}
          autoFocus
          onChange={pick}
        />
      )}
    />
  );
}

/**
 * An enum: its labels drop under the cell, through the shared list (`useEnumDrop`): Enter
 * picks the highlighted label and stages, a click picks, and a text that is no label stays allowed.
 */
function EnumEditor(props: CellEditorProps): React.JSX.Element {
  const { edit, open } = props;
  const list = useEnumDrop({
    labels: open.enumLabels ?? [],
    text: keywordOf(open) ? '' : open.text,
    onPick: (label) => edit.setText(label),
    onPickAndCommit: (label) => {
      edit.setText(label);
      edit.save();
    }
  });
  return (
    <AnchoredEditor
      {...cellLayerProps(props, false)}
      field={(ids) => <OneLine {...props} ids={ids} onTyped={list.onTyped} onKey={list.onKey} />}
      {...(list.drop ? { drop: list.drop } : {})}
    />
  );
}

/**
 * A date or a timestamp: the calendar drops under the cell through the column's codec, so
 * the field keeps PostgreSQL's text (`useCalendarDrop`). Escape closes it first; Down opens it.
 */
function DateEditor(props: CellEditorProps): React.JSX.Element {
  const { edit, open } = props;
  const codec = sqlDateCodecOf(inputTypeOf(open)) ?? SQL_DATE_TEXT;
  const calendar = useCalendarDrop({
    text: keywordOf(open) ? '' : open.text,
    codec,
    onChange: (text) => edit.setText(text)
  });
  return (
    <AnchoredEditor
      {...cellLayerProps(props, false)}
      field={(ids) => (
        <OneLine {...props} ids={ids} mono placeholder={codec.placeholder} onKey={calendar.onKey} />
      )}
      {...(calendar.drop ? { drop: calendar.drop } : {})}
    />
  );
}
