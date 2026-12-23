/** Paste URL, shared by the engine forms that read a URL, typed on the fields it reads. */

import type {
  AppliedUrl,
  PasteUrlState
} from '@renderer/features/modals/system/connectionModal/sql/sqlForm.types';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField } from '@renderer/primitives/layout/formSection';

/** What the Paste URL box reads of a form's model. */
export interface PasteUrlModel {
  pasteUrl: PasteUrlState;
  appliedUrl: AppliedUrl | null;
  openPasteUrl(): void;
  setPasteUrl(value: string): void;
  applyPasteUrl(): void;
  cancelPasteUrl(): void;
}

/**
 * Paste URL: a temporary input with Apply and Cancel. Apply moves the fields into the form and
 * clears the box; the URL text is kept nowhere. A parse error shows inline and names no
 * credential.
 */
export function PasteUrl({
  model,
  description,
  placeholder
}: {
  model: PasteUrlModel;
  /** The engine's words under the box, such as the URL forms it takes. */
  description: string;
  placeholder: string;
}) {
  const { pasteUrl, appliedUrl } = model;
  // Escape in the open box is its Cancel, before the modal's own claim.
  useEscapeClaim(pasteUrl.open, () => {
    model.cancelPasteUrl();
    return true;
  });
  if (!pasteUrl.open) {
    return (
      <div className="flex flex-col gap-1">
        <div>
          <Button
            size="sm"
            variant="secondary"
            type="button"
            onClick={model.openPasteUrl}
            // After Apply or Cancel the box is gone: the focus comes back here, not to the page.
            autoFocus={pasteUrl.returnFocus}
            data-testid="connection-paste-url"
          >
            Paste URL
          </Button>
        </div>
        {appliedUrl && (
          <div className="text-xs text-foreground-secondary" data-testid="connection-url-summary">
            <span className="block truncate" title={appliedUrl.summary}>
              Filled in from {appliedUrl.summary}
            </span>
            {appliedUrl.notes.map((note) => (
              <span key={note} className="block break-words">
                {note}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <FormField label="Connection URL" description={description} error={pasteUrl.error ?? undefined}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            type="password"
            value={pasteUrl.value}
            onChange={(e) => model.setPasteUrl(e.target.value)}
            onKeyDown={(e) => {
              // Enter applies the URL and does not submit the form.
              if (e.key === 'Enter') {
                e.preventDefault();
                model.applyPasteUrl();
              }
            }}
            placeholder={placeholder}
            autoComplete="off"
            autoFocus
            invalid={pasteUrl.error !== null}
            data-testid="connection-paste-url-input"
          />
        </div>
        <Button
          size="sm"
          variant="primary"
          type="button"
          onClick={model.applyPasteUrl}
          data-testid="connection-paste-url-apply"
        >
          Apply
        </Button>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={model.cancelPasteUrl}
          data-testid="connection-paste-url-cancel"
        >
          Cancel
        </Button>
      </div>
    </FormField>
  );
}
