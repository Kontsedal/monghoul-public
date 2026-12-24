---
title: Modals with long tasks: progress, cancel and errors
type: guide
covers:
  - src/renderer/workspace/longTask.ts @87a723433bdf
  - src/renderer/primitives/modal/modalFooter/
  - src/renderer/utils/logger.ts @f4207974e703
  - src/sidecar/platform/logger.ts @dee132a5104e
edges:
  - {type: part-of, target: modal-conventions.md}
  - {type: related, target: ../flows/operation-lifecycle.md}
  - {type: related, target: ../pitfalls/modal-id-from-context.md}
last_verified: 2026-12-22
confidence: high
---

# Modals with long tasks: progress, cancel and errors

Read this page when a modal starts work that takes more than a few seconds. It says how the modal
follows the operation, stops it, closes itself and reports a failure. The map of the modal pages is [modal-conventions](modal-conventions.md).

## Progress Tracking (Long Operations)

For operations that take more than a few seconds (imports, exports, data generation, schema
analysis), the controller calls the **`longTask(ctx, …)` composable**
(`src/renderer/workspace/longTask.ts`). Do not hand-roll a poll: the composable owns the gated
subscription, the SSE feed merge, the terminal-status close and the shared poll's cadence counter. A
mistake in any of those is hard to see in one modal.

```ts
// in the controller
const task = longTask(ctx, {
  onClose: () => ctx.deps.modals.close(modalId)
});

async function handleExport(): Promise<void> {
  // Validate before `start()`. Starting first flashes the progress bar on for a frame
  // before the error toast and the `reset()` that undoes it.
  if (!filePath.value) {
    ctx.deps.toast.error('Please select a file location');
    return;
  }

  const operationId = task.start('Starting export...');
  try {
    await exportToCSV.run({ ...vars, operationId });
  } catch (err) {
    task.reset();  // abandon tracking without closing
    ctx.deps.toast.error(errorMessage(err, 'Export failed'));
  }
}

return {
  isExporting: task.isRunning,
  exportProgress: task.progress,
  cancel: task.cancel,
  handleExport
};
```

**`closeOn` defaults to every terminal status (`completed`, `failed`, `cancelled` and `unknown`),
and no modal in the app overrides it.** A narrower default such as `['completed']` causes a silent
revert. `finish()` clears `seed` and `operationId` on any terminal status, so the progress block
unmounts and the footer flips back to the form with nothing said. Pass `closeOn` only for a modal
that still has something to show after the task ends, and say in a comment what that is. `progress`
is a `computed` over the operations feed, so it arrives with the sidecar's own `operation:updated`
push rather than on the next poll tick.

`task.start` makes the id of a job that the controller sends. `task.follow(operationId)` takes the id
of a job that is already sent and sends nothing. A modal that is built again after a cover uses
`follow` (see "A covered modal can keep its place"). Both write `operationId` last, so a followed job that has already ended
finishes at once and does not start again.

The progress bar goes in the footer, beside the cancel. `ModalFooter`'s `task` prop draws both,
so a modal does not render a bar of its own (see Cancellation below).

Do **not** use `setTimeout` to refresh the tree. Let task completion events + cache invalidation
handle it.

## Cancellation (Long Operations)

All long-running operations **must** be cancellable. `task.cancel` already is the cancellation. The
composable holds the `operations.cancelTask` mutation and fires it for the run's own operation id.
So the controller exposes it directly and never calls the procedure itself.

**While a task runs, one live control stops it. It names what it stops, and no disabled twin
sits beside it.** Pass the running task to `ModalFooter` as `task`. While it is set,
the footer is the task's progress bar and its cancel, and nothing else:

```tsx
<ModalFooter
  onCancel={() => ctrl.closeModal(ctrl.modalId)}
  task={
    ctrl.isExporting
      ? { cancelLabel: 'Cancel Export', onCancel: ctrl.cancel, progress: ctrl.exportProgress }
      : undefined
  }
>
  <Button onClick={ctrl.handleExport} disabled={!ctrl.canExport} variant="primary" size="sm">
    <MdIcon className="inline mr-1" size={14} />
    Start Export
  </Button>
</ModalFooter>
```

A footer `Cancel` disabled by `loading` beside a live `Cancel Export` reads as a broken Cancel:
the two differ by one word and the shorter one does nothing. So the long-task footer drops the
dismiss button. The Schema view's cancel sits beside its progress bar (`schemaModal.status.tsx`),
and its footer keeps a live `Close` during an analysis, because that modal does not lock.

Rules:
- `cancelLabel` names what it stops: `Cancel Export`, never a bare `Cancel`
- `cancelVariant` is `danger` by default, for a cancel that leaves half-written documents with no
  rollback. A cancel that leaves a partial file at a path the user chose takes `secondary`. The
  exports split on this: see `exportCollectionModal.view.tsx`
- `progress` is `null` before the first progress arrives, and the cancel shows all the same. Leave
  `progress` out when the body already shows the bar, as Export Query Results does
- The dismiss button, `leftContent` and the children are not rendered while `task` is set. The
  modal passes `dismissable={!running}` as well, so the header's close button is disabled and
  Escape and the backdrop do nothing
- The footer keeps the keyboard focus across the swap. The start button unmounts when the task
  starts, so the footer moves the focus to the cancel. When the task ends and the modal stays
  open, the footer moves the focus to its last live button
- `cancel` is fire-and-forget by design. A failed cancel is logged by the root `onError` sink, not
  toasted. The modal closes off the resulting `'cancelled'` status, which `closeOn` lists by default
- **Say what a cancel leaves behind, before the user starts.** These operations write as they go
  and have no rollback. A cancelled copy leaves a half-populated target database, and a cancelled
  file export leaves a partial file. Rename Database says so in its own `AlertBox`, because the
  answer decides whether the user presses the button. A source comment is not enough

## Modal IDs

Use `useModalSettings()` to get the modal's `id` for `closeModal()`. This ensures correct behavior when multiple modals are stacked.

```tsx
const { id } = useModalSettings();
// ...
closeModal(id);
```

Avoid hardcoded modal ID strings like `closeModal('import-database')`. Use `id` from the settings context instead.

## Error Handling

For a mutation that a long task follows, call `task.reset()` and show the error, as in the
"Progress Tracking" example.

For immediate mutations (no progress tracking), show toast errors:

```tsx
try {
  await mutation.mutateAsync({ ... });
  toast.success('Done!');
  closeModal(id);
} catch (error) {
  if (error instanceof Error) {
    toast.error(`Failed: ${error.message}`);
  } else {
    toast.error('Operation failed');
  }
}
```

## Logging

- **Sidecar**: Use `logger` from `src/sidecar/platform/logger.ts`
- **Renderer modals**: Use `logger` from `src/renderer/utils/logger.ts` (sends to server via tRPC)
- Never use `console.log/error/warn` in either one
