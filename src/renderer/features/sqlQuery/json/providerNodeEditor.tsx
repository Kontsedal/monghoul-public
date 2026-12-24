/**
 * The editor of a node of a JSON cell's open tree: the
 * anchored editor's layer on the node's row in the open panel, as a cell's edit is on its cell.
 *
 * - **The anchor.** The node's row (`data-node-path`) in the panel open under its row
 *   (`data-expanded-for`). The field covers the node's value and leaves its key in view.
 * - **The field.** String, Number and Null edit in one line, in the panel's monospace. JSON edits
 *   an object or an array, and a long text or one with a line break, in the text box; a short JSON
 *   value stays one line. Boolean is true and false. Null shows `null` as the placeholder, and a
 *   typed text makes it a String.
 * - **The toolbar.** The chip lists String, Number, Boolean, Null and JSON; Cancel and Stage, or
 *   Save with Stage edits off.
 * - **Keys.** Enter stages in one line, Ctrl+Enter in the text box, Escape cancels. Tab goes to the
 *   toolbar: a node edit has no Tab chain.
 * - **A refusal** (a number JSON does not take, text that is not JSON, the draft's limit) shows
 *   under the field, and the edit stays open.
 * - **A click elsewhere** stages the node, as a cell's edit stages.
 */

import { useValue } from '@kontsedal/olas-react';
import { needsArea } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import type {
  NodeEdit,
  ProviderNodeEdit
} from '@renderer/features/sqlQuery/json/providerQuery.nodeEdit';
import { AnchoredEditor, editHint } from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import {
  BooleanField,
  booleanFieldWidth,
  CellFrame,
  TextBoxField
} from '@renderer/results/grid/anchoredEditor/layerFields';
import { attrValue, nodeValueBox } from '@renderer/results/grid/anchoredEditor/layerShapes';
import { EditToolbar } from '@renderer/results/grid/anchoredEditor/toolbar';
import { useAnchoredLayer } from '@renderer/results/grid/anchoredEditor/useAnchorRect';
import { InCellEditor } from '@renderer/results/grid/inCellEditor';
import type React from 'react';
import {
  refocusField,
  type SqlEditLayerProps,
  STAGE_WORD,
  TEXT_BOX_WIDTH
} from '../edit/editLayerParts';
import { NODE_INPUT, NODE_KIND, NODE_TYPE_OPTIONS } from '../edit/sqlEditTypes';

/**
 * The node's row in the panel open under its row. With no open panel (an edit started from a
 * command), the cell under edit: it carries the outline too.
 */
function findNodeRow(scroller: HTMLElement | null, open: NodeEdit): Element | null {
  return (
    scroller?.querySelector(
      `[data-expanded-for="${open.rowIndex}"] [data-node-path="${attrValue(open.path)}"]`
    ) ??
    scroller?.querySelector('[role="rowgroup"] .tv-cell--editing') ??
    null
  );
}

/** Whether a node's text needs the text box: an object, an array, or a long or broken text. */
const nodeNeedsBox = (open: NodeEdit) =>
  open.kind === 'json' && (/^\s*[[{]/.test(open.text) || needsArea(open.text));

export function NodeLayer({
  edit,
  node,
  open,
  hostRef,
  scrollerRef,
  isSmall,
  onReveal
}: SqlEditLayerProps & { node: ProviderNodeEdit; open: NodeEdit }): React.JSX.Element | null {
  // Save while an edit is written at once (Stage edits off), as the cell's layer says.
  const commit = useValue(edit.commit ?? STAGE_WORD);
  const layer = useAnchoredLayer({
    hostRef,
    scrollerRef,
    findAnchor: () => findNodeRow(scrollerRef.current, open),
    shape: nodeValueBox,
    fixedField: !nodeNeedsBox(open)
  });
  if (!layer) return null;
  const { anchor, place } = layer;
  const box = nodeNeedsBox(open);
  const boolean = open.kind === 'boolean';
  const invalid = open.error !== undefined;
  const label = `Edit ${open.label}`;
  const fieldWidth = box
    ? Math.min(Math.max(anchor.width, TEXT_BOX_WIDTH), place.maxWidth ?? Infinity)
    : boolean
      ? booleanFieldWidth(anchor.width)
      : undefined;
  return (
    <AnchoredEditor
      anchor={anchor}
      {...place}
      fieldGrows={box}
      {...(fieldWidth === undefined ? {} : { fieldWidth })}
      error={open.error}
      hint={editHint({ commit, multiline: box, typeChoice: true })}
      onBlurOutside={() => {
        const now = node.editing.peek();
        if (now?.rowIndex === open.rowIndex && now.columnId === open.columnId) {
          if (now.path === open.path) node.save();
        }
      }}
      onEscape={() => node.cancel()}
      {...(onReveal ? { onReveal } : {})}
      {...(boolean
        ? {
            onFieldKey: (e: React.KeyboardEvent) => {
              if (e.key !== 'Enter' && e.key !== 'Escape') return false;
              e.preventDefault();
              if (e.key === 'Enter') node.save();
              else node.cancel();
              return true;
            }
          }
        : {})}
      field={(ids) =>
        box ? (
          <TextBoxField
            value={open.text}
            ariaLabel={label}
            describedBy={ids.describedBy}
            errorId={ids.errorId}
            invalid={invalid}
            mono
            caret="end"
            onChange={(text) => node.setText(text)}
            onCommit={() => node.save()}
            onCancel={() => node.cancel()}
          />
        ) : boolean ? (
          <BooleanField
            value={open.text === 'true'}
            ariaLabel={label}
            autoFocus
            onChange={(value) => node.setText(String(value))}
          />
        ) : (
          <CellFrame small={isSmall} mono invalid={invalid}>
            <InCellEditor
              value={open.kind === 'null' ? '' : open.text}
              placeholder={open.kind === 'null' ? 'null' : undefined}
              ariaLabel={label}
              describedBy={ids.describedBy}
              errorId={ids.errorId}
              invalid={invalid}
              caret="select"
              onChange={(text) => {
                // A typed text over Null is a String, as a typed text over SQL NULL is a value.
                if (node.editing.peek()?.kind === 'null') node.setKind('string');
                node.setText(text);
              }}
              onCommit={() => node.save()}
              onCancel={() => node.cancel()}
              onGrow={() => {}}
            />
          </CellFrame>
        )
      }
      toolbar={
        <EditToolbar
          commit={commit}
          commitKey={box ? 'Ctrl+Enter' : 'Enter'}
          typeValue={NODE_INPUT[open.kind]}
          typeOptions={NODE_TYPE_OPTIONS}
          onTypeChange={(type) => {
            node.setKind(NODE_KIND[type] ?? 'string');
            refocusField(place);
          }}
          blocked={invalid}
          onCommit={() => node.save()}
          onCancel={() => node.cancel()}
        />
      }
    />
  );
}
