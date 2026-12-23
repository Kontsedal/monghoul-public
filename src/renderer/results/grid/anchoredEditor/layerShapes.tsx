/**
 * Where the anchored editor's field sits on an anchor that is wider than the value it edits: a
 * node's row in an expanded panel, for every engine.
 */
import type { LayerRect } from './anchoredEditor';

/** The field's width over a node's value: wide enough for a number or a short text. */
const NODE_FIELD_MIN = 160;
const NODE_FIELD_MAX = 280;

/** An attribute value in a selector: its quotes and backslashes escaped. */
export const attrValue = (value: string): string => value.replace(/["\\]/g, '\\$&');

/**
 * The field's box on a node's row (`data-node-path`): from its value, 4 px before it, to the
 * row's end, between 160 and 280 px, so the row's key stays in view. Any other element keeps its
 * own box.
 */
export function nodeValueBox(box: LayerRect, element: Element, hostBox: DOMRect): LayerRect {
  if (!element.hasAttribute('data-node-path')) return box;
  const value = element.querySelector('button > span:last-child, div > span:last-child');
  if (!value) return box;
  const left = value.getBoundingClientRect().left - hostBox.left - 4;
  const width = Math.min(NODE_FIELD_MAX, Math.max(NODE_FIELD_MIN, box.left + box.width - left));
  return { left, top: box.top, width, height: box.height };
}
