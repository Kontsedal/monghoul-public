# Map: the renderer

The React renderer: its controller and view split, the olas state layer, and the parts of the window
that hold behaviour (tabs, Run, the palette, the sidebar, the editor, results). Each line is one
page and the question it answers. The rules for how the UI looks are on
[the UI map](ui.md). Back to [the router](../index.md).

## How renderer code is built

- [how-to-renderer](../guides/how-to-renderer.md): how do I add a preference, command, token, modal or tab?
- [client-architecture](../guides/client-architecture.md): how do I write renderer code: the folders, controller, view, bridge?
- [controller-view-pattern](../decisions/controller-view-pattern.md): why are logic and presentation separate files, side by side?
- [renderer-app](../modules/renderer-app.md): what is the presentation half: the app shell, the mount points, Tauri plugins?
- [logic](../modules/logic.md): what holds across the logic files: the roots, the deps, the queries, the event bus?
- [logic-writes](../modules/logic-writes.md): where are the shared write functions that take the tRPC client first?
- [renderer-hooks-and-contexts](../modules/renderer-hooks-and-contexts.md): which hooks and contexts exist, and how does a controller reach them?
- [renderer-utils](../modules/renderer-utils.md): what is in `utils/`: the bridge, the logger, Monaco setup, tree IDs, formatters?
- [dialog-paths-are-windows-paths](../pitfalls/dialog-paths-are-windows-paths.md): why can a dialog path not be split on `/`?

## The olas state layer

- [why-olas](../decisions/why-olas.md): why olas, and which three rules make it work?
- [olas-strictmode-construction](../pitfalls/olas-strictmode-construction.md): why may nothing one-shot run in controller construction?
- [olas-write-vs-replace](../pitfalls/olas-write-vs-replace.md): which of the three write doors of a query does the caller need?
- [olas-reset-aborts](../pitfalls/olas-reset-aborts.md): why does `Mutation.reset()` stop a run in flight?
- [olas-refetch-rejects](../pitfalls/olas-refetch-rejects.md): why does `refetch()` reject where react-query resolved?
- [olas-invalidation-needs-a-subscriber](../pitfalls/olas-invalidation-needs-a-subscriber.md): when does an awaited invalidation wait for the new data?
- [olas-enabled-detaches](../pitfalls/olas-enabled-detaches.md): why does a query's data go `undefined` on `enabled: false`?
- [olas-optimistic-needs-cancel](../pitfalls/olas-optimistic-needs-cancel.md): why does an optimistic `setData` need `cancel()` first?
- [olas-prefetch-is-a-cache-read](../pitfalls/olas-prefetch-is-a-cache-read.md): why can a decision not rest on `prefetch`?
- [olas-fixed-refetch-interval](../pitfalls/olas-fixed-refetch-interval.md): who owns a polled query's timer, and what stops it?
- [olas-detached-setters](../pitfalls/olas-detached-setters.md): may I pass an olas setter as a value, or put `useField()` in a dep array?
- [react-state-dies-on-a-panel-move](../pitfalls/react-state-dies-on-a-panel-move.md): why does a tab lose its React state on a panel move?
- [memo-comparator-must-list-invisible-props](../pitfalls/memo-comparator-must-list-invisible-props.md): which props must a `memo` comparator list?

## Tabs, Run and windows

- [run-action](../flows/run-action.md): how does Run reach the sidecar, and how do Stop and a lost reply work?
- [detached-windows](../flows/detached-windows.md): what does a detached window own, and how does it see other writes?
- [two-window-listeners-share-one-key-press](../pitfalls/two-window-listeners-share-one-key-press.md): why did one Ctrl+Z undo two things?

## The command palette

- [palette-commands-and-keys](../flows/palette-commands-and-keys.md): how does a palette command find its tab, and what are its keys?
- [palette-preview-reads-only-cached-data](../decisions/palette-preview-reads-only-cached-data.md): why may the palette's preview not fetch?
- [render-order-is-ranking](../pitfalls/render-order-is-ranking.md): why did grouping the palette's rows open the wrong result?

## The sidebar and its tree

- [sidebar](../modules/sidebar.md): what are the sidebar's sections, and which page covers each part?
- [sidebar-tree-sync](../flows/sidebar-tree-sync.md): how does the cached tree of a MongoDB connection stay in sync?
- [sidebar-favorites](../modules/sidebar-favorites.md): how do saved queries in the Favorites section work?
- [connection-tree-select](../modules/connection-tree-select.md): how does the connection form choose what the tree shows?
- [a-null-drop-override-meant-both-no-opinion-and-no](../pitfalls/a-null-drop-override-meant-both-no-opinion-and-no.md): why did a refused drop show a caret?
- [wrapped-dnd-listeners-swallow-container-events](../pitfalls/wrapped-dnd-listeners-swallow-container-events.md): why does the Tree miss a row's click?
- [keyboard-drag-needs-its-own-geometry](../pitfalls/keyboard-drag-needs-its-own-geometry.md): why does a keyboard drag need its own geometry?

## The editor

- [editor](../modules/editor.md): what does every Monaco surface share: the hook, the theme, the lazy load, Escape?
- [monaco-paints-before-its-theme-and-its-tokenizer-exist](../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md): why does the editor flash an unstyled light theme?
- [monaco-language-services-moved](../pitfalls/monaco-language-services-moved.md): where did Monaco 0.56 move the TypeScript service?

## Results

- [result-menus-binding](../flows/result-menus-binding.md): where does a result menu write: the source, the generation, the `_id` rule?
- [document-multi-select](../flows/document-multi-select.md): how do selection and bulk actions work in the table and tree views?
- [chart-view](../modules/chart-view.md): how does the Chart view turn rows into a chart, from profile to option?
- [a-fresh-result-draws-its-first-suggestion](../decisions/a-fresh-result-draws-its-first-suggestion.md): what does the Chart view draw first?
- [a-bucket-count-does-not-prove-a-bucket-each](../pitfalls/a-bucket-count-does-not-prove-a-bucket-each.md): when is a date interval safe on a grouped result?
- [a-spread-into-math-min-overflows-the-stack](../pitfalls/a-spread-into-math-min-overflows-the-stack.md): why does `Math.min(...rows)` throw?
- [an-estimatesize-change-is-invisible-to-the-virtualizer](../pitfalls/an-estimatesize-change-is-invisible-to-the-virtualizer.md): why is a new `estimateSize` ignored?
- [a-detail-read-must-not-blank-the-row-it-already-has](../pitfalls/a-detail-read-must-not-blank-the-row-it-already-has.md): what may a detail pane hide while the record loads?
