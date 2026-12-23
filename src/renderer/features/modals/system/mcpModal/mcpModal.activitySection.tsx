import type {
  MCPModalController as Controller,
  MCPActivityArgsMode
} from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import { FormSection } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';
import { MdHistory } from 'react-icons/md';
import { SettingRow } from './mcpModal.controls';

/**
 * Each label says what the mode KEEPS, because that is the part with a privacy consequence:
 * summary mode stores submitted query code verbatim up to 10 KB, and the default is where
 * almost everyone stays.
 */
const ARGS_MODE_OPTIONS: SelectOption[] = [
  { value: 'metadata', label: 'Metadata only' },
  { value: 'summary', label: 'Summary — includes query text' },
  { value: 'full', label: 'Full arguments' }
];

/** Activity: what the audit trail records, and where to read it. */
export const ActivitySection = memo(function ActivitySection({
  ctrl,
  settings
}: {
  ctrl: Controller;
  settings: NonNullable<Controller['settings']>;
}) {
  return (
    <FormSection title="Activity" icon={MdHistory}>
      <SettingRow
        label="Arguments"
        /*
         * This sentence does not promise that credentials are never recorded: that would rest
         * on a
         * KEY-NAME denylist, which cannot see a credential pasted into the body of a query,
         * and
         * summary mode keeps query text. An absolute the code cannot keep is worse than no
         * sentence
         * at all, so it describes the mechanism instead.
         */
        description="What the trail records for each tool call. Fields that name a credential — passwords, URIs, tokens — are redacted in every mode."
        control={
          <Select
            data-testid="mcp-args-mode"
            options={ARGS_MODE_OPTIONS}
            value={settings.activityArgsMode}
            onChange={(value) => ctrl.handleSetArgsMode(value as MCPActivityArgsMode)}
            /* Wide enough for the longest option, "Summary — includes query text": a truncated privacy
            setting is the one label that has to read in full.

            `w-full` below `sm`, where `SettingRow` has stacked and 230px is wider than the
            modal
            itself. The string cannot fit inline at that width by any arrangement, so it
            truncates
            INSIDE the control instead of escaping it, and the trigger carries a `title` so
            the whole
            option is still readable. */
            className="w-full sm:w-[230px]"
            selectSize="sm"
          />
        }
      />
      {settings.activityArgsMode === 'full' && (
        <AlertBox variant="warning">
          <span data-testid="mcp-args-mode-warning">
            Full argument storage can persist sensitive data (query values, row and document
            contents). Stored only on this machine.
          </span>
        </AlertBox>
      )}
      {/* Not a warning: a plain statement of what the mode you are on keeps, on the two modes
      that keep query text. */}
      {settings.activityArgsMode === 'summary' && (
        <p
          className="text-xs leading-relaxed"
          data-testid="mcp-args-mode-note"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Queries an AI submits are stored as written (up to 10 KB) so you can read back what ran.
          Choose Metadata only to record which connection and database were touched, and on MongoDB
          which collection, without the query text.
        </p>
      )}
      {/* One pointer, not two: the footer's AI pill already opens the activity drawer from
      anywhere, without making the user close this modal. The full trail is the one thing this
      section can offer that nothing else does. */}
      <div className="flex items-center gap-1.5 pt-0.5">
        <Button
          data-testid="mcp-open-logs"
          onClick={ctrl.handleOpenLogs}
          variant="secondary"
          size="sm"
        >
          View all activity
        </Button>
      </div>
    </FormSection>
  );
});
