---
title: Modal Design Conventions
type: guide
covers:
  - src/renderer/features/modals/
  - src/renderer/primitives/modal/
edges:
  - {type: related, target: client-architecture.md}
  - {type: related, target: ../pitfalls/modal-id-from-context.md}
  - {type: related, target: ui-guide.md}
  - {type: related, target: modal-conventions-components.md}
  - {type: related, target: modal-conventions-layout.md}
  - {type: related, target: modal-conventions-stack.md}
  - {type: related, target: modal-conventions-tasks.md}
  - {type: related, target: modal-conventions-forms.md}
last_verified: 2026-12-22
confidence: high
---

# Modal Design Conventions

Read this page before you add or change a modal. It names the shared parts, shows the skeleton every
modal follows and ends with a checklist. The pages under "Which page to open" hold the details.

## Shared Components

Modal building blocks live in `src/renderer/primitives/` (the `modal/`, `form/`, `layout/`, and `feedback/` categories). The `Modal` shell + provider + `useModals`/`useModalSettings` hooks live in `src/renderer/workspace/modals/modalSystem.tsx`. Import each block from its own module, because there is no barrel file.

| Component | Purpose |
|---|---|
| `Modal` | Shell: title bar, close button, backdrop, the `sm`/`md`/`lg`/`xl` scale, the focus trap and Escape |
| `ModalContent` | Scrollable content area with standard padding — no height of its own |
| `ModalBreadcrumb` | Connection / database / collection path indicator |
| `ModalFooter` | Bottom bar with Cancel button + action slot + optional left content. While a long task runs, its progress and the one control that stops it |
| `ModalTabBar` | Tab bar with optional icons and indicator dots |
| `AlertBox` | Info, warning, error or success callout box |
| `TagList` | Removable tag/chip list (for filters, selections) |
| `FormSection` | Titled form group with optional icon and variants (`default` / `outlined` / `subtle`) |
| `FormField` | Label + description + error wrapper for a single input |
| `FormGrid` | Responsive column grid (1, 2, or 3 cols) |
| `FileLocationPicker` | File/directory input with browse button |
| `ProgressBar` | Operation progress with percentage and description |

## Modal Structure

Every modal follows this skeleton:

```tsx
import { Modal, useModalSettings, useModals } from '@renderer/workspace/modals/modalSystem';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { FormSection, FormField } from '@renderer/primitives/layout/formSection';

export const MyModal = ({ connectionId, dbName }: Props) => {
  const { closeModal } = useModals();
  const { id } = useModalSettings();

  return (
    <Modal title="Modal Title">
      <ModalContent>
        <ModalBreadcrumb segments={[...]} />
        {/* Form sections */}
        <FormSection title="Section" icon={MdIcon}>
          <FormField label="Field" description="Help text">
            {/* Input / Select / etc. */}
          </FormField>
        </FormSection>
        {/* Optional alert */}
        <AlertBox variant="info" title="Note:">
          Explanation text here.
        </AlertBox>
      </ModalContent>

      {/* A long task passes `task` here instead. See modal-conventions-tasks. */}
      <ModalFooter onCancel={() => closeModal(id)} loading={isLoading}>
        <Button onClick={handleSubmit} variant="primary" size="sm" disabled={!canSubmit}>
          <MdIcon className="inline mr-1" size={14} />
          Submit
        </Button>
      </ModalFooter>
    </Modal>
  );
};
```

## Which page to open

| To | Open |
|---|---|
| Use a building block, a control, a segmented control or an `InfoTip` | [modal-conventions-components](modal-conventions-components.md) |
| Pick a width, a text size or a colour | [modal-conventions-layout](modal-conventions-layout.md) |
| Handle Escape, stack or cover a modal, open one after an `await` | [modal-conventions-stack](modal-conventions-stack.md) |
| Run a long task: progress, cancel, close, errors | [modal-conventions-tasks](modal-conventions-tasks.md) |
| Label a file format, build add and remove rows or a settings tree | [modal-conventions-forms](modal-conventions-forms.md) |

## Rules every modal shares

- **Compose the shell and the blocks.** Do not hand-roll a box, a tab bar, a tag list or a form group.
- **All colours are CSS variables.**
- **Close by the context's `id`**, never by a written string.

## Checklist for New Modals

- [ ] Uses `Modal` + `ModalContent` + `ModalFooter` structure
- [ ] Picks a `size` from the scale. Never a width, height or `max-height` of its own
- [ ] Passes `dismissable={!<in-flight>}` if it has a long operation, matching `ModalFooter`'s `task`
- [ ] A long operation has one live cancel, named for what it stops, and no disabled Cancel beside it
- [ ] Puts `autoFocus` on the field the user came to type in. The shell leaves a claimed focus alone
- [ ] Shows `ModalBreadcrumb` when it acts on a connection, database or collection. An
      application-level modal, such as Operation Logs, has none, and neither has a modal with no
      resource in its props, such as Document Diff
- [ ] Uses `useModalSettings()` for `id` (no hardcoded modal ID strings)
- [ ] Uses `AlertBox` instead of hand-rolled info/warning boxes
- [ ] Uses `TagList` instead of hand-rolled removable tag lists
- [ ] Uses `ModalTabBar` for multi-tab modals instead of hand-rolled tab bars
- [ ] Uses `FormSection` + `FormField` for all form groups
- [ ] All colors use CSS variables (no hardcoded hex: use `var(--color-action-text)` instead of `#ffffff`)
- [ ] Long operations use progress tracking pattern (not `setTimeout` for refresh)
- [ ] Errors logged via `logger`, not `console.error`
- [ ] Format labels match the table on [modal-conventions-forms](modal-conventions-forms.md)
- [ ] Buttons use `size="sm"`, icons use `size={14}`
- [ ] Every text size comes from the Typography table. Use no `text-[Npx]`, no inline `fontSize`
- [ ] Dismissal reads **Cancel** when there is an unsaved edit or a pending action, **Close** for a read-only surface
- [ ] Error handling uses try/catch with `mutateAsync` (see [modal-conventions-tasks](modal-conventions-tasks.md))
