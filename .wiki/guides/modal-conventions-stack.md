---
title: Modal keyboard, layers and covered modals
type: guide
covers:
  - src/renderer/workspace/modals/modalSystem.tsx @c4c765337c1b
  - src/renderer/keybindings/escapeClaims.ts @1aa5618df5e3
  - src/renderer/editor/widgetEscapeClaim.ts @2d161c7b5190
  - src/renderer/workspace/modals/coveredModalMemory.ts @a7ee3ff63b1b
  - src/renderer/workspace/modals/coveredLongTask.ts @49d7f5cde30f
  - src/renderer/workspace/modals/whileLive.ts @c9be69728d37
edges:
  - {type: part-of, target: modal-conventions.md}
last_verified: 2026-12-22
confidence: high
---

# Modal keyboard, layers and covered modals

Who gets Escape, where a modal sits, and how a modal keeps its place under another one. The map of the modal pages is [modal-conventions](modal-conventions.md).

## Keyboard and Focus

The shell owns all of it. A modal does not add key handlers for these.

| Key | Behaviour |
|---|---|
| `Escape` | Closes, unless `dismissable={false}`. An open popup inside closes first |
| `Tab` / `Shift+Tab` | Cycles within the dialog |
| Backdrop click | Closes, and only when the press AND the release both land on the dimmer |
| Close button | Closes. It is disabled while `dismissable={false}` |

**Two rules of the shell**, both pinned by
`src/renderer/workspace/modals/__tests__/modalSystem.client.test.tsx`:

- **Escape closes a shell-based modal.** The shell traps focus inside the dialog, so without an
  Escape handler a keyboard user is held in a modal with no key that dismisses it.
- **The shell does not steal `autoFocus`.** The header's × is above the children in DOM order, so
  focusing the first focusable descendant would open every form on Close. The mount effect leaves
  focus alone when something inside has claimed it, prefers a real input when nothing has, and
  falls back to the dialog rather than to a button.

**Escape goes to the innermost open surface.** The global `app.closeDialog` command
runs from the keybinding dispatcher's capture-phase `window` listener, so it sees every Escape
before anything in a modal does. It offers the key to a stack of Escape claims, newest first
(`src/renderer/keybindings/escapeClaims.ts`). The claim that takes the key stops the event, so
one Escape closes one thing.

- Every `Modal` claims Escape while it is mounted. A locked modal takes the key and does nothing.
- A popup claims it while it is open, such as `AutocompleteInput`, `InfoTip`, `Select`, `Dropdown`,
  `Menu` and the command palette. A small form inside a modal, such as the connection dialog's Paste
  URL, claims it too. A shortcut edit in the Hotkeys modal claims it while the new
  chord waits to be saved.
- Operation Logs and AI Activity claim it for the selected row, so the first Escape deselects and
  the next one closes the window.
- With no claim, the command closes every modal. Only a stack entry with no `Modal` shell, such as
  the crash fallback, reaches that.

The command must not call `closeAllModals` on every Escape: Escape would then close a modal whose task
still runs.

A surface inside a modal that gives Escape a meaning calls `useEscapeClaim(open, close)`. It keeps
its own key handler as well, for a render with no dispatcher, as in a component test. For `Modal`
that fallback is the dialog's own listener. It is bound to the dialog and not to `document`.
`confirmModal` and `passwordPrompt` capture Escape on `document` from the layer above, and a
document listener in the shell would tear down both layers at once.

A Monaco editor claims Escape while one of its widgets is open
(`src/renderer/editor/widgetEscapeClaim.ts`). The widgets are the suggestion list, find, the
signature help box, rename, the two peeks, the quick fix menu and an inline message. Monaco closes
its widgets from its own listener on the editor, so this claim answers `'target'` and not `true`.
The command then declines the key, and the event goes on to Monaco. The claim answers only for a
key pressed inside the editor, because the find box stays open when the focus leaves it.
`src/renderer/editor/monacoSetup.ts` attaches the claim to every editor Monaco creates, so a
modal that hosts an editor needs no code for it.

`dismissable={false}` is for a modal with a long operation in flight, and it is the same signal
`ModalFooter` takes as `task`. The two must not disagree about whether the work may be abandoned
by accident. Escape, the backdrop and the header's close button all honour it, and the
close button shows it as disabled.

## Layers

There are two places a modal can be, and they are not a deeper stack.

**The stack** (`ModalProvider`) renders only its top entry, and `workspace/modals/modalChild.ts` disposes a
covered modal's controller to match. Everything opened with `openModal` lives here.

**The top layer** (`layer="top"`) sits above the stack and disturbs nothing below it.
`ConfirmProvider` and `PasswordPromptProvider` render there. They own their open state and settle a
promise, so they pass their own `onClose`. A stack close would do nothing for them.

A registry modal can be drawn on the top layer by a host. A registry component hardcodes its own
`<Modal …>` and cannot be handed props by whoever renders it, so the host wraps it in
`ModalSettingsProvider` with an `id`, an `onClose` and `layer="top"`. `Modal` reads the prop first,
then the context, then the stack. The mutation review shows Document Diff this way
(`mutationReviewDialog.tsx`). The diff is drawn after the review, as a sibling, so it is on top.

A new modal with a form goes on the stack, not on the top layer.

## A covered modal can keep its place

A modal on the stack that another modal opens on top of loses its controller, so it comes back
reset. Without the memory below, Report Issue or the link between Operation Logs and AI Activity
clears the filters, the page and the selection. A modal that should come back where
it was does three things, and `workspace/modals/coveredModalMemory.ts` holds the parts:

1. **Read the key while it is built.** `coveredModalKey(modalId)` returns the stack entry's props
   object. `ModalProvider` publishes that same object each time the entry reaches the top. A new
   open builds a new object, so the key survives a cover and an uncover, and a fresh open cannot
   read an old place. Read it during construction, because after that the top can be another
   modal.
2. **Restore from `recallCoveredState(key)`** as the initial values of the signals. A search effect
   that resets the page must skip its first run, or it resets the restored page.
3. **Save on every dispose** with `rememberCoveredState(key, place)`. The `WeakMap` drops the
   place with the entry. View state the bridge owns, such as a splitter or a scroll position, goes
   in a plain object that the controller hands out. The saved place holds that object by
   reference, so a write that lands after the dispose still counts.

A draft is not the only thing a cover must keep. The place can also hold a one-shot job and the open
sections of the modal:

- **A one-shot job.** A modal that sends a job when it opens, such as the progress modal of the query
  export, would send it again when it is built again after an uncover. Store the operation id in
  `coveredModalMemory` for the stack entry. A controller that finds the id calls
  `task.follow(operationId)` and sends nothing. Pass `keepWatchOnDispose: true` to `longTask`, so the
  feed still holds the verdict of a job that ended while the modal was covered, and record the end
  with `onEnd`. A controller built after the job ended closes the modal at once. `follow` reads the
  operations list once. A job that neither the list nor the feed holds any more ended while
  nobody watched, or never arrived. So the handle ends it and closes the modal. A cover during the
  enqueue aborts the request; that controller then says and closes nothing, and the one built
  again follows. See `exportQueryProgressModal.controller.ts`.
- **A job a click started, and the form.** The three import modals and Generate Data make their
  `longTask` through `coveredLongTask` (`workspace/modals/coveredLongTask.ts`). It keeps the form that the controller's `keepForm` reader gives, and the running job, for
  the stack entry. The controller built again starts from `restored`, follows the job, and closes
  at once when the job ended. Its footer is the job's progress, so there is no second Start, and
  its `handleImport` or `handleGenerate` starts nothing while a job runs. A cover can come while
  Start waits for the sidecar's answer, before the sidecar holds the operation. The controller
  sends the request through `task.sent`, and `coveredLongTask` keeps it with the job. The
  controller built again waits for the answer before it reads the operations list. It follows an
  accepted start, and shows the form again after a refused one. The refusal
  reaches the controller built again through `onStartRefused`, so Generate Data on a SQL table
  shows its note, such as the table changed. These start mutations are
  `detached`, so a cover does not abort the request, and the earlier controller's catch still
  shows a refusal's toast.
- **A draft and open sections.** The MCP settings modal keeps its port draft and its open sections
  across a cover by AI Activity (`McpModalPlace` in `mcpModal.controller.ts`). It does not keep the
  pending scope, because that is a write in flight and the write clears it.

**A member that opens a modal after an `await` uses `modalsWhileLive(ctx)`.** The user can close the
tab, or replace the result, while the member waits for a confirm, a save dialog or a sidecar read.
`modalsWhileLive(ctx)` (`workspace/modals/whileLive.ts`) wraps `deps.modals.openRegistry` and drops an
open after `ctx` is disposed. A window that loads on its first open goes on the stack after its
load. So the dispose also withdraws each open that still waits for its load: `openRegistry`
returns a withdraw, and the stack reads the open's `live` when the window goes on it. A window already on the stack stays. The export dropdown and Add Relationship use it. A member
that is live for the life of the root does not need it.

**The stack keeps the order of the opens.** Each open gets an `order` in `ModalProvider`. A window
that goes on the stack after its load goes under any window opened after it. So two lazy windows
whose loads end in the other order still stack in the order of the opens.

**Two windows that link to each other must not stack copies.** The stack closes by id, so two
entries with one id close together. The window that opened the other says so in a prop,
`openedFrom`. A link back to the window underneath then closes this window and hands over the row
to select with `handBackSelection`, instead of opening a second copy on top. The two log windows
are the example: `logsModal.place.ts` and `aiActivityModal.controller.ts`.
