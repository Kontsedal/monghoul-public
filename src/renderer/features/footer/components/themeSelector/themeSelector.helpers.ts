/**
 * The theme dropdown's four hover handlers. They are DOM presentation with no controller
 * meaning, so the bridge owns them, but as bodies here rather than inline arrow functions, so
 * they are testable without React.
 */

/**
 * Just the part of an element the four handlers touch. Narrow on purpose: a
 * `CSSStyleDeclaration` satisfies it, and so does the `{ style: {} }` literal a test
 * passes — no `document` required.
 */
export interface HoverTarget {
  style: { backgroundColor: string; color: string };
}

/** Hovering a theme row. The active row keeps its selection colour. */
export function applyItemHoverEnter(target: HoverTarget, isActive: boolean): void {
  if (!isActive) target.style.backgroundColor = 'var(--color-hover)';
}

export function applyItemHoverLeave(target: HoverTarget, isActive: boolean): void {
  if (!isActive) target.style.backgroundColor = 'transparent';
}

/** The "Customize Themes…" button, which has no active state. */
export function applyEditorHoverEnter(target: HoverTarget): void {
  target.style.backgroundColor = 'var(--color-hover)';
  target.style.color = 'var(--color-foreground)';
}

export function applyEditorHoverLeave(target: HoverTarget): void {
  target.style.backgroundColor = 'var(--color-background-secondary)';
  target.style.color = 'var(--color-foreground-secondary)';
}
