/**
 * The tree's CSS, injected once per document rather than imported.
 *
 * A `<style>` tag rather than a `.css` file because the detached-window renderer mounts into a
 * document Vite's stylesheet injection never reaches — see `injectStyles` for the idempotence
 * guard that lets every mount call it.
 */
const TREE_STYLES = `
.tree-row {
  display: flex;
  align-items: center;
  /* Every row paints its own surface. Only the --alt rows used to have a background, so half the
     list was transparent and whatever had been painted underneath it stayed on screen: arrowing
     up and down left the focus ring's left edge behind on exactly the odd rows, one 50% pass over
     another until it read as a solid green tick beside them. A row that repaints its own
     background has nothing to leave behind. */
  background-color: var(--color-background);
  border-bottom: 1px solid var(--color-border);
  transition: background-color 0.1s, opacity 0.15s;
  outline: none;
}
.tree-row:hover {
  background-color: var(--color-section-resultViewer-rowHoverBackground) !important;
}
/* An outline, not an inset box-shadow: --match and --current-match below set box-shadow on this
   same element and come later in this sheet, so the ring lost the cascade to them and a match you
   arrowed onto showed no focus at all -- which is the one row you are looking at while stepping
   through matches. outline-offset keeps it inside the row, where the shadow drew it. */
.tree-row--focused {
  outline: 1px solid color-mix(in srgb, var(--color-primary) 50%, transparent);
  outline-offset: -1px;
}
.tree-row--doc-header {
  background-color: var(--color-background-secondary);
  cursor: pointer;
}
.tree-row--doc-header:hover {
  background-color: var(--color-hover) !important;
}
/* Selected document headers. Mixed into the solid secondary background rather
   than into transparent, so the sticky-header overlay stays opaque. */
.tree-row--selected {
  background-color: color-mix(in srgb, var(--color-primary) 12%, var(--color-background-secondary)) !important;
}
.tree-row--selected:hover {
  background-color: color-mix(in srgb, var(--color-primary) 20%, var(--color-background-secondary)) !important;
}
.tree-select-box {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1.5px solid var(--color-border-control);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  background-color: var(--color-background-secondary);
  transition: border-color 0.15s, background-color 0.15s;
}
.tree-select-box:hover {
  border-color: var(--color-primary);
}
.tree-select-box--checked {
  background-color: color-mix(in srgb, var(--color-primary) 15%, var(--color-background-secondary));
  border-color: var(--color-primary);
}
.tree-row--alt {
  background-color: var(--color-section-resultViewer-rowAlternateBackground);
}
.tree-row--dimmed {
  opacity: 0.3;
}
.tree-row--dimmed:hover {
  opacity: 0.6;
}
.tree-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-right: 4px;
  flex-shrink: 0;
  border-radius: 3px;
  transition: background-color 0.1s;
}
.tree-toggle--active {
  cursor: pointer;
}
.tree-toggle--active:hover {
  background-color: var(--color-hover);
}
.tree-toggle__icon {
  font-size: 14px;
  color: var(--color-foreground-secondary);
  transition: color 0.1s;
}
.tree-toggle--active:hover .tree-toggle__icon {
  color: var(--color-foreground);
}
.tree-toggle__icon--primary {
  color: var(--color-primary);
}
.tree-toggle--active:hover .tree-toggle__icon--primary {
  color: var(--color-secondary);
}
.tree-toolbar-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--color-foreground-secondary);
  cursor: pointer;
  transition: background-color 0.1s, color 0.1s;
}
.tree-toolbar-btn:hover {
  background-color: var(--color-hover);
  color: var(--color-foreground);
}
.tree-search-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  font-size: var(--text-12px);
  color: var(--color-foreground);
  padding: 2px 4px;
}
.tree-search-input::placeholder {
  color: var(--color-foreground-tertiary);
}
.tree-resize-handle {
  position: absolute;
  right: -3px;
  top: 0;
  bottom: 0;
  width: 5px;
  cursor: col-resize;
  z-index: 2;
  background: transparent;
  transition: background-color 0.15s;
}
.tree-resize-handle:hover,
.tree-resize-handle--active {
  background-color: var(--color-primary);
}
.tree-row--match {
  background-color: color-mix(in srgb, var(--color-primary) 12%, transparent) !important;
  box-shadow: inset 2px 0 0 var(--color-primary);
}
.tree-row--match:hover {
  background-color: color-mix(in srgb, var(--color-primary) 20%, var(--color-section-resultViewer-rowHoverBackground)) !important;
}
/* The match the find bar is ON. It used to differ from a plain match only by the strength of the
   same primary tint, 25% against 12%, which is not a difference you can find by eye in a list of
   them. It takes a full --color-highlight ring now, the same step the table's
   .tv-cell--match.tv-cell--focused takes. */
.tree-row--current-match {
  background-color: color-mix(in srgb, var(--color-highlight) 22%, transparent) !important;
  box-shadow: inset 0 0 0 2px var(--color-highlight);
}
.tree-row--current-match .tree-match-mark {
  background-color: color-mix(in srgb, var(--color-highlight) 60%, transparent);
  /* The value's type colour on the strong mark reads at about 2:1, so the text takes the foreground. */
  color: var(--color-foreground);
}
/* --color-highlight, not --color-primary: the row-selected style above is primary too, so a
   match inside a selected row used to disappear into it. See tableView.css. */
.tree-match-mark {
  background-color: color-mix(in srgb, var(--color-highlight) 30%, transparent);
  border-radius: 2px;
  padding: 0 1px;
}
`;

let stylesInjected = false;
export const injectStyles = () => {
  if (stylesInjected) return;
  const style = document.createElement('style');
  style.textContent = TREE_STYLES;
  document.head.appendChild(style);
  stylesInjected = true;
};
