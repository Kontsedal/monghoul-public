/**
 * The anchored editor's toolbar: the type chip when the edit has a choice, then Cancel and the
 * commit button. SQL stages to the draft (Stage), MongoDB writes at once (Save); the buttons show
 * icons with the word as tooltip and accessible name. The chip shows for a nullable or defaulted
 * SQL column and every MongoDB value; without it the owner's `label` names the field. Focus order
 * is chip, Cancel, commit. Stateless.
 */

import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import type { EditInputType, EditTypeOption } from '@renderer/results/components/edit/editInputs';
import type React from 'react';
import { MdCheck, MdClose } from 'react-icons/md';

/**
 * The commit word: `Stage` keeps the value in a draft, `Save` writes it (MongoDB, and a SQL or
 * Redis connection whose Stage edits setting is off).
 */
export type EditCommit = 'Stage' | 'Save';

export interface EditToolbarProps {
  commit: EditCommit;
  /** The key that commits: Enter in one line, Ctrl+Enter in a text box. */
  commitKey: 'Enter' | 'Ctrl+Enter';
  /** The type choice. The chip shows only with two options or more. */
  typeValue?: EditInputType;
  typeOptions?: readonly EditTypeOption[];
  onTypeChange?: (type: EditInputType) => void;
  /**
   * What the field edits, such as a column and its type or "Value of token", in place of the chip
   * when the edit has no type choice, so the bar is not empty beside its two buttons.
   */
  label?: string;
  /** A refusal stands: the commit button is off until the value changes. */
  blocked?: boolean;
  /** A MongoDB write is in flight: the commit button shows the spinner. */
  saving?: boolean;
  onCommit: () => void;
  onCancel: () => void;
}

/** The ARIA spelling of a key, for `aria-keyshortcuts`. */
const ARIA_KEY = { Enter: 'Enter', 'Ctrl+Enter': 'Control+Enter' } as const;

export function EditToolbar({
  commit,
  commitKey,
  typeValue,
  typeOptions,
  onTypeChange,
  label,
  blocked = false,
  saving = false,
  onCommit,
  onCancel
}: EditToolbarProps): React.JSX.Element {
  const showType = typeValue !== undefined && typeOptions !== undefined && typeOptions.length > 1;
  return (
    <div
      role="toolbar"
      aria-label="Edit actions"
      data-testid="edit-toolbar"
      className="flex flex-wrap items-center gap-1 p-1"
    >
      {showType && (
        <Select
          variant="ghost"
          selectSize="xs"
          className="shrink-0"
          options={typeOptions.map((option) => ({ value: option.value, label: option.label }))}
          value={typeValue}
          onChange={(value) => onTypeChange?.(value as EditInputType)}
          disabled={saving}
          aria-label="Type"
          data-testid="edit-type"
        />
      )}
      {!showType && label && (
        // It takes the room the buttons leave, at most 15rem, and is cut with a title. Its base
        // size is 0, so a long name never wraps the buttons to a second line.
        <span
          className="min-w-0 flex-1 basis-0 max-w-60 truncate px-1 text-11 text-foreground-tertiary"
          title={label}
          data-testid="edit-label"
        >
          {label}
        </span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="xs"
          className="w-6 px-0"
          title="Cancel (Escape)"
          aria-label="Cancel"
          aria-keyshortcuts="Escape"
          data-testid="edit-cancel"
          disabled={saving}
          onClick={onCancel}
        >
          <MdClose size={14} aria-hidden="true" />
        </Button>
        <Button
          variant="tint"
          size="xs"
          className="w-6 px-0"
          title={`${commit} (${commitKey})`}
          aria-label={commit}
          aria-keyshortcuts={ARIA_KEY[commitKey]}
          data-testid="edit-save"
          disabled={blocked}
          loading={saving}
          onClick={onCommit}
        >
          {!saving && <MdCheck size={14} aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}
