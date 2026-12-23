/**
 * MongoDB's value editor: the anchored editor's layer over the value under edit (over a table cell,
 * a tree row's value or an expanded panel's node; the owner gives the anchor). It reads the edit's
 * state itself, so a keystroke redraws only the layer.
 * - The field comes from the BSON type (`mongoEditorFor`): one line, a grown String's text box,
 *   true and false, a Date's calendar, a String's schema suggestions, Null as an empty field with a
 *   `null` placeholder.
 * - The toolbar: the type chip, Cancel and Save (which writes at once, with a spinner).
 * - Keys: Enter saves one line, Ctrl+Enter a text box, Escape cancels, Alt+Enter grows a String,
 *   Alt+Down opens the types; Tab goes to the toolbar (no Tab chain, since each Save is a write).
 * - A refusal shows under the field, and Save is off while a value refusal stands.
 * - A click away closes an unchanged edit; a changed one stays open and its toolbar flashes.
 *   Nothing is written by a click away.
 * - Out of view, the row stays drawn and the layer hides; a key in the hidden field brings the
 *   anchor back (`onReveal`).
 */

import { type ReadSignal, signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { LayerRect } from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import {
  AnchoredEditor,
  type AnchoredEditorProps,
  editHint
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
import {
  editChanged,
  type MongoEditorKind,
  mongoEditorFor,
  NUMERIC_TYPES
} from '@renderer/results/resultViewer.editorKind';
import { ISO_DATE_TEXT } from '@renderer/results/values/dateText';
import {
  type EditableType,
  type EditingState,
  formatValueForInput
} from '@renderer/results/values/documentEdit';
import type React from 'react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { MONGO_TYPE_OPTIONS } from './editInputs';

/** What the layer reads and calls of MongoDB's edit (`resultViewer.inlineEdit.ts`). */
export interface MongoEditApi {
  editingState: ReadSignal<EditingState | null>;
  isSaving: ReadSignal<boolean>;
  /** A String field's suggestions from the schema analysis. */
  enumValues: ReadSignal<string[] | undefined>;
  setValue: (value: unknown) => void;
  setType: (type: EditableType) => void;
  save: () => void;
  cancel: () => void;
  /** Alt+Enter or a paste of several lines: a String grows into the text box. */
  grow: () => void;
  /** Counts the asks for a look at the open edit: the toolbar flashes on each. */
  attention: ReadSignal<number>;
  /** The commit word: Stage while an edit goes to the draft (Stage edits on), else Save. */
  commit?: ReadSignal<EditCommit>;
}

/** The commit word of an edit that names none: MongoDB writes on Save. */
const SAVE_WORD = signal<EditCommit>('Save');

export interface MongoEditLayerProps {
  edit: MongoEditApi;
  /** The layer's host in the view. */
  hostRef: RefObject<HTMLDivElement | null>;
  /** The view's scroll container. */
  scrollerRef: RefObject<HTMLElement | null>;
  /** The element the edit at `path` covers; null when it is not drawn. */
  findAnchor: (scroller: HTMLElement | null, path: string) => Element | null;
  /** The anchor's box from its element's box, when the field covers part of the element. */
  shape?: (box: LayerRect, element: Element, hostBox: DOMRect) => LayerRect;
  isSmall: boolean;
  /** A key in the hidden layer: the view scrolls the anchor back into view. */
  onReveal?: (() => void) | undefined;
  /**
   * A number's field aligns right, as the table's number cells do. The tree shows every value at
   * the left, so its editor does too.
   */
  alignNumbers?: boolean;
}

/** The width of the text box: at least 320 px, over the next cells. */
const TEXT_BOX_WIDTH = 320;
/** How long the toolbar flashes after a click away from a changed edit. */
const FLASH_MS = 700;

/** The layer of the open edit, or nothing. A new path mounts a new one. */
export function MongoEditLayer(props: MongoEditLayerProps): React.JSX.Element | null {
  const state = useValue(props.edit.editingState);
  if (!state) return null;
  return <PathLayer key={state.path} {...props} state={state} />;
}

function PathLayer({
  edit,
  state,
  hostRef,
  scrollerRef,
  findAnchor,
  shape,
  isSmall,
  onReveal,
  alignNumbers = true
}: MongoEditLayerProps & { state: EditingState }): React.JSX.Element | null {
  const isSaving = useValue(edit.isSaving);
  const enumValues = useValue(edit.enumValues);
  // A String grows into the text box on Alt+Enter or a paste of several lines: a view fact.
  const [flash, setFlash] = useState(0);
  // A new edit refused while this one has a change asks for a look.
  const attention = useValue(edit.attention);
  const attentionAtMount = useRef(attention);
  useEffect(() => {
    if (attention !== attentionAtMount.current) setFlash((n) => n + 1);
  }, [attention]);
  useEffect(() => {
    if (flash === 0) return;
    const timer = setTimeout(() => setFlash(0), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  const kind = mongoEditorFor(state, enumValues, state.expanded === true);
  const box = kind === 'area';
  const layer = useAnchoredLayer({
    hostRef,
    scrollerRef,
    findAnchor: () => findAnchor(scrollerRef.current, state.path),
    ...(shape ? { shape } : {}),
    fixedField: !box
  });
  if (!layer) return null;
  return (
    <MongoEditor
      edit={edit}
      state={state}
      kind={kind}
      enumValues={enumValues}
      isSaving={isSaving}
      isSmall={isSmall}
      alignNumbers={alignNumbers}
      anchor={layer.anchor}
      place={layer.place}
      attention={flash > 0}
      onReveal={onReveal}
      onGrow={() => edit.grow()}
      onClickAway={() => {
        const now = edit.editingState.peek();
        if (now?.path !== state.path) return;
        if (editChanged(now)) setFlash((n) => n + 1);
        else edit.cancel();
      }}
    />
  );
}

/** The field's name for a screen reader: `Edit <path>`, the path with no document index. */
const labelOf = (path: string) => `Edit ${path.replace(/^doc\[\d+\]\./, '').replace(/^\./, '')}`;

function MongoEditor({
  edit,
  state,
  kind,
  enumValues,
  isSaving,
  isSmall,
  alignNumbers,
  anchor,
  place,
  attention,
  onReveal,
  onGrow,
  onClickAway
}: {
  edit: MongoEditApi;
  state: EditingState;
  kind: MongoEditorKind;
  enumValues: string[] | undefined;
  isSaving: boolean;
  isSmall: boolean;
  alignNumbers: boolean;
  anchor: LayerRect;
  place: LayerPlace;
  attention: boolean;
  onReveal: (() => void) | undefined;
  onGrow: () => void;
  onClickAway: () => void;
}): React.JSX.Element {
  const box = kind === 'area';
  const text = formatValueForInput(state.value, state.currentType);
  const invalid = state.error !== undefined || state.writeError !== undefined;
  // Every commit path: no Save while a value refusal stands or a write runs. A
  // refused write saves again with the same value.
  const commit = () => {
    if (state.error !== undefined || isSaving) return;
    edit.save();
  };
  const commitWord = useValue(edit.commit ?? SAVE_WORD);
  const label = labelOf(state.path);
  const numeric = alignNumbers && NUMERIC_TYPES.has(state.currentType);
  const mono = state.currentType === 'objectId' || state.currentType === 'date';
  const setText = (next: string) => {
    // A typed text over Null is a String, as a typed text over SQL NULL is a value.
    if (edit.editingState.peek()?.currentType === 'null') edit.setType('string');
    edit.setValue(next);
  };
  const list = useEnumDrop({
    labels: kind === 'enum' ? (enumValues ?? []) : [],
    text,
    onPick: (value) => edit.setValue(value),
    onPickAndCommit: (value) => {
      edit.setValue(value);
      commit();
    }
  });
  const calendar = useCalendarDrop({
    text: kind === 'date' ? text : '',
    codec: ISO_DATE_TEXT,
    onChange: (next) => edit.setValue(next),
    active: kind === 'date'
  });
  const drop = kind === 'enum' ? list : kind === 'date' ? calendar : undefined;
  const refocus = () =>
    requestAnimationFrame(() =>
      place.ref.current?.querySelector<HTMLElement>('[data-testid="edit-value"]')?.focus()
    );

  const common: Omit<AnchoredEditorProps, 'field'> = {
    anchor,
    ...place,
    error: state.error ?? state.writeError,
    hint: editHint({ commit: commitWord, multiline: box, typeChoice: true }),
    attention,
    ...(onReveal ? { onReveal } : {}),
    onBlurOutside: () => {
      if (!isSaving) onClickAway();
    },
    onEscape: () => edit.cancel(),
    ...(drop?.drop ? { drop: drop.drop } : {}),
    toolbar: (
      <EditToolbar
        commit={commitWord}
        commitKey={box ? 'Ctrl+Enter' : 'Enter'}
        typeValue={state.currentType}
        typeOptions={MONGO_TYPE_OPTIONS}
        onTypeChange={(type) => {
          edit.setType(type as EditableType);
          refocus();
        }}
        blocked={state.error !== undefined}
        saving={isSaving}
        onCommit={commit}
        onCancel={() => edit.cancel()}
      />
    )
  };

  if (kind === 'boolean') {
    return (
      <AnchoredEditor
        {...common}
        fieldWidth={booleanFieldWidth(anchor.width)}
        onFieldKey={(e) => {
          if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'radio') return false;
          const key = e.key.toLowerCase();
          if (!e.ctrlKey && !e.metaKey && !e.altKey && (key === 't' || key === 'f')) {
            e.preventDefault();
            edit.setValue(key === 't');
            return true;
          }
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.preventDefault();
            if (e.key === 'Enter') commit();
            else edit.cancel();
            return true;
          }
          return false;
        }}
        field={() => (
          <BooleanField
            value={state.value === true}
            ariaLabel={label}
            autoFocus
            onChange={(value) => edit.setValue(value)}
          />
        )}
      />
    );
  }

  if (box) {
    return (
      <AnchoredEditor
        {...common}
        fieldGrows
        fieldWidth={Math.min(Math.max(anchor.width, TEXT_BOX_WIDTH), place.maxWidth ?? Infinity)}
        field={(ids) => (
          <TextBoxField
            value={text}
            ariaLabel={label}
            describedBy={ids.describedBy}
            errorId={ids.errorId}
            invalid={invalid}
            caret="end"
            readOnly={isSaving}
            onChange={(next) => edit.setValue(next)}
            onCommit={commit}
            onCancel={() => edit.cancel()}
          />
        )}
      />
    );
  }

  return (
    <AnchoredEditor
      {...common}
      field={(ids) => (
        <CellFrame small={isSmall} numeric={numeric} mono={mono} invalid={invalid}>
          <InCellEditor
            value={kind === 'null' ? '' : text}
            placeholder={kind === 'null' ? 'null' : undefined}
            ariaLabel={label}
            describedBy={ids.describedBy}
            errorId={ids.errorId}
            invalid={invalid}
            align={numeric ? 'right' : 'left'}
            caret="select"
            readOnly={isSaving}
            onChange={(next) => {
              setText(next);
              drop?.onTyped();
              // A typed line break or a long String grows into the text box.
              if (kind !== 'null' && state.currentType === 'string' && /\n/.test(next)) onGrow();
            }}
            onKey={(e) => drop?.onKey(e) ?? false}
            onCommit={commit}
            onCancel={() => edit.cancel()}
            onGrow={() => {
              if (edit.editingState.peek()?.currentType === 'string') onGrow();
            }}
          />
        </CellFrame>
      )}
    />
  );
}
