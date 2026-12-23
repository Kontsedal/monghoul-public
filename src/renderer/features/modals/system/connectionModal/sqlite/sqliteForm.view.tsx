import type { SqliteFormTab } from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormGrid, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import {
  STAGE_EDITS_DESCRIPTION,
  STAGE_EDITS_LABEL
} from '@renderer/workspace/providers/stageEdits';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import { SQLITE_QUERY_TIMEOUT_MS } from '@shared/providers/sqlite/sqliteLimits';
import { memo, type ReactNode } from 'react';
import { MdFolderOpen, MdNoteAdd, MdSettings, MdShield, MdStorage } from 'react-icons/md';
import { ConnectionNameRow } from '../connectionModal.nameRow';
import type { SqliteFormModel } from './sqliteForm.bridge';

/** Brings a message that just appeared into view: a callback ref runs once, on mount. */
const scrollIntoViewRef = (element: HTMLDivElement | null): void => {
  element?.scrollIntoView?.({ block: 'nearest' });
};

/**
 * The SQLite form's body: the name row, the General tab with the
 * database file, the Advanced tab with the access mode, the limits and write protection, and the
 * footer with Test and Save. The connection modal's shell renders it inside its one `Modal`.
 */
export const SqliteForm = memo(function SqliteForm({
  model,
  databaseType
}: {
  model: SqliteFormModel;
  databaseType?: ReactNode;
}) {
  const { draft, errors, testState } = model;
  const tabs: ModalTab[] = [
    {
      key: 'general',
      label: 'General',
      icon: MdStorage,
      hasError: !!errors.file,
      testId: 'connection-tab-general'
    },
    {
      key: 'advanced',
      label: 'Advanced',
      icon: MdSettings,
      hasError: !!errors.queryTimeoutSeconds || !!errors.resultCap,
      testId: 'connection-tab-advanced'
    }
  ];

  return (
    <form
      onSubmit={model.handleSubmit}
      className="flex flex-col flex-1 min-h-0"
      data-testid="connection-modal"
      data-provider="sqlite"
    >
      <ModalContent>
        {model.profileDeleted && (
          <div role="alert" ref={scrollIntoViewRef}>
            <AlertBox
              variant="error"
              title="This connection was deleted in another window."
              data-testid="connection-profile-deleted"
            >
              There is nothing left to save. Close this dialog.
            </AlertBox>
          </div>
        )}
        {model.staleSave && (
          <div role="alert" ref={scrollIntoViewRef}>
            <AlertBox
              variant="warning"
              title="This connection changed in another window."
              data-testid="connection-stale-save"
            >
              <div className="flex items-center justify-between gap-2">
                <span>Reload takes in the other changes and keeps the fields you edited here.</span>
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  onClick={model.reloadProfile}
                  disabled={model.reloading}
                  data-testid="connection-reload"
                >
                  Reload
                </Button>
              </div>
            </AlertBox>
          </div>
        )}
        {databaseType}
        <ConnectionNameRow
          name={draft.name}
          onNameChange={(name) => model.update({ name })}
          error={errors.name}
          color={draft.color}
          onColorChange={(color) => model.update({ color })}
          placeholder="Leave empty to name it after the file"
        />

        <ModalTabBar
          ariaLabel="Connection settings"
          tabs={tabs}
          activeTab={model.activeTab}
          onTabChange={(tab) => model.setActiveTab(tab as SqliteFormTab)}
        />

        {model.activeTab === 'general' && <SqliteGeneralTab model={model} />}
        {model.activeTab === 'advanced' && <SqliteAdvancedTab model={model} />}

        {testState.status === 'failed' && (
          <div role="alert" ref={scrollIntoViewRef}>
            <AlertBox
              variant="error"
              title="The connection test failed."
              data-testid="connection-test-error"
            >
              {testState.message}
            </AlertBox>
          </div>
        )}
        {model.formError && (
          <div role="alert" ref={scrollIntoViewRef}>
            <AlertBox
              variant="error"
              title="The connection was not saved."
              data-testid="connection-save-error"
            >
              {model.formError}
            </AlertBox>
          </div>
        )}
      </ModalContent>

      <ModalFooter
        onCancel={model.cancel}
        loading={model.isLoading}
        leftContent={
          <>
            {testState.status === 'testing' ? (
              <Button
                type="button"
                variant="secondary"
                onClick={model.cancelTest}
                size="sm"
                data-testid="connection-test-cancel"
              >
                Cancel test
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                onClick={model.testConnection}
                disabled={model.isLoading || model.profileDeleted}
                size="sm"
                data-testid="connection-test-btn"
              >
                Test Connection
              </Button>
            )}
            <TestStatus model={model} />
          </>
        }
      >
        <Button
          type="submit"
          variant="primary"
          loading={model.isLoading}
          disabled={model.profileDeleted}
          size="sm"
          data-testid="connection-save-btn"
        >
          {model.mode === 'add' ? 'Create Connection' : 'Save Changes'}
        </Button>
      </ModalFooter>
    </form>
  );
});

/** General: the database file, chosen through the host's Open and Save dialogs. */
function SqliteGeneralTab({ model }: { model: SqliteFormModel }) {
  const { draft, errors } = model;
  const file = draft.file;
  return (
    <div className="space-y-4">
      <FormSection title="Database file" icon={MdStorage}>
        <FormField
          label="File"
          description={
            file?.intent === 'create'
              ? 'A new, empty database is made at this place when you save.'
              : 'A SQLite database file on this computer. Monghoul opens only the file you choose here.'
          }
          error={errors.file}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className="min-w-0 flex-1 truncate rounded border px-2 py-1.5 font-mono text-xs"
              style={{
                borderColor: errors.file ? 'var(--color-error)' : 'var(--color-border)',
                color: file ? 'var(--color-foreground)' : 'var(--color-foreground-secondary)'
              }}
              title={file?.path ?? 'No file chosen'}
              data-testid="sqlite-file-path"
            >
              {file?.path ?? 'No file chosen'}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={model.openFile}
              disabled={model.isLoading}
              data-testid="sqlite-open-file"
            >
              <MdFolderOpen size={14} aria-hidden="true" />
              Open file…
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={model.newFile}
              disabled={model.isLoading}
              data-testid="sqlite-new-file"
            >
              <MdNoteAdd size={14} aria-hidden="true" />
              New file…
            </Button>
          </div>
        </FormField>
      </FormSection>
    </div>
  );
}

const range = (limit: { min: number; max: number }, scale = 1) =>
  `${limit.min / scale} to ${limit.max / scale}`;

/** Advanced: the access mode, the limits, result storage and write protection. */
function SqliteAdvancedTab({ model }: { model: SqliteFormModel }) {
  const { draft, errors } = model;
  return (
    <div className="space-y-4">
      <FormSection title="Access and limits" icon={MdSettings}>
        <FormField
          label="Access mode"
          description="Read-only opens the file read-only, so SQLite refuses every statement that changes it."
        >
          <Select
            value={draft.accessMode}
            onChange={(value) => model.update({ accessMode: value as 'read-only' | 'read-write' })}
            options={[
              { value: 'read-write', label: 'Read/write' },
              { value: 'read-only', label: 'Read-only' }
            ]}
            data-testid="connection-access-mode"
          />
        </FormField>
        <FormGrid cols={2}>
          <FormField
            label="Query timeout (seconds)"
            description={`From ${range(SQLITE_QUERY_TIMEOUT_MS, 1000)}. A write also waits this long for a lock.`}
            error={errors.queryTimeoutSeconds}
          >
            <Input
              value={draft.queryTimeoutSeconds}
              inputMode="numeric"
              onChange={(e) => model.update({ queryTimeoutSeconds: e.target.value })}
              invalid={!!errors.queryTimeoutSeconds}
              data-testid="connection-query-timeout"
            />
          </FormField>
          <FormField
            label="Result cap (rows)"
            description={`From ${range(SQL_RESULT_CAP)}.`}
            error={errors.resultCap}
          >
            <Input
              value={draft.resultCap}
              inputMode="numeric"
              onChange={(e) => model.update({ resultCap: e.target.value })}
              invalid={!!errors.resultCap}
              data-testid="connection-result-cap"
            />
          </FormField>
        </FormGrid>
        <Checkbox
          checked={draft.storeResultDocs === 'on'}
          onChange={(checked) => model.update({ storeResultDocs: checked ? 'on' : 'off' })}
          label="Save query results"
          description="When off, result rows stay out of the local database and the query log. Rows still show while the app is open."
          data-testid="connection-store-result-docs"
        />
        <Checkbox
          checked={draft.autoRunOnOpen}
          onChange={(autoRunOnOpen) => model.update({ autoRunOnOpen })}
          label="Auto-run on open"
          description="Run a query automatically the first time its tab is opened from the tree or a saved query. Only a read runs."
          data-testid="connection-auto-run-on-open"
        />
      </FormSection>
      <FormSection title="Write Protection" icon={MdShield} testId="write-protection-section">
        <Checkbox
          checked={draft.writeProtection}
          onChange={(writeProtection) => model.update({ writeProtection })}
          label="Confirm every write on this connection"
          description="A dialog asks before each statement that changes data (INSERT, UPDATE, DELETE, DROP and the like) and before grid changes apply."
          data-testid="connection-write-protection"
        />
        <Checkbox
          checked={draft.stageEdits}
          onChange={(stageEdits) => model.update({ stageEdits })}
          label={STAGE_EDITS_LABEL}
          description={STAGE_EDITS_DESCRIPTION}
          data-testid="connection-stage-edits"
        />
      </FormSection>
    </div>
  );
}

/** The footer's short test status. */
function TestStatus({ model }: { model: SqliteFormModel }) {
  const state = model.testState;
  if (state.status === 'idle') return null;
  const [text, color] =
    state.status === 'testing'
      ? ['Testing…', 'var(--color-foreground-secondary)']
      : state.status === 'cancelled'
        ? ['Test cancelled', 'var(--color-foreground-secondary)']
        : state.status === 'failed'
          ? ['Could not open the file', 'var(--color-error)']
          : [state.text, 'var(--color-success)'];
  return (
    <span
      className="min-w-0 truncate text-xs font-medium"
      style={{ color }}
      title={text}
      role="status"
      data-testid="connection-test-status"
      data-test-status={state.status}
    >
      {text}
    </span>
  );
}
