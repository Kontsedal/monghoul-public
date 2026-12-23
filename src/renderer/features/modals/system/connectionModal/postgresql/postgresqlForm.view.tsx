import type { PostgresqlFormTab } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import { POSTGRESQL_FORM } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { memo, type ReactNode } from 'react';
import { MdSecurity, MdSettings, MdStorage } from 'react-icons/md';
import { ConnectionNameRow } from '../connectionModal.nameRow';
import { PostgresqlAdvancedTab } from './postgresqlForm.advancedTab';
import { PostgresqlGeneralTab } from './postgresqlForm.generalTab';
import { PostgresqlSecurityTab } from './postgresqlForm.securityTab';
import { PostgresqlTreeOptions } from './postgresqlForm.treeOptions';

/** Brings a message that just appeared into view: a callback ref runs once, on mount. */
const scrollIntoViewRef = (element: HTMLDivElement | null): void => {
  element?.scrollIntoView?.({ block: 'nearest' });
};

const GENERAL_FIELDS = ['host', 'port', 'database', 'username'] as const;
const SECURITY_FIELDS = [
  'caPath',
  'sshHost',
  'sshPort',
  'sshUsername',
  'sshPrivateKeyPath'
] as const;
const ADVANCED_FIELDS = ['connectTimeoutSeconds', 'queryTimeoutSeconds', 'resultCap'] as const;

/**
 * The PostgreSQL form's body: the header rows, the General, Security and Advanced tabs, the tree
 * options under them, and the footer with Test and Save. The connection modal's shell renders it
 * inside its one `Modal`.
 */
export const PostgresqlForm = memo(function PostgresqlForm({
  model,
  databaseType,
  openAtFilter = false
}: {
  model: PostgresqlFormModel;
  databaseType?: ReactNode;
  /** Open with what the tree shows open and in view. */
  openAtFilter?: boolean;
}) {
  const { draft, errors, testState } = model;
  const tabs: ModalTab[] = [
    {
      key: 'general',
      label: 'General',
      icon: MdStorage,
      hasError: GENERAL_FIELDS.some((field) => errors[field]),
      testId: 'connection-tab-general'
    },
    {
      key: 'security',
      label: 'Security',
      icon: MdSecurity,
      indicator: draft.sshEnabled || draft.tlsMode !== 'disable',
      hasError: SECURITY_FIELDS.some((field) => errors[field]),
      testId: 'connection-tab-security'
    },
    {
      key: 'advanced',
      label: 'Advanced',
      icon: MdSettings,
      hasError: ADVANCED_FIELDS.some((field) => errors[field]),
      testId: 'connection-tab-advanced'
    }
  ];

  return (
    <form
      onSubmit={model.handleSubmit}
      className="flex flex-col flex-1 min-h-0"
      data-testid="connection-modal"
      data-provider={(model.engine ?? POSTGRESQL_FORM).providerId}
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
        />

        <ModalTabBar
          ariaLabel="Connection settings"
          tabs={tabs}
          activeTab={model.activeTab}
          onTabChange={(tab) => model.setActiveTab(tab as PostgresqlFormTab)}
        />

        {model.activeTab === 'general' && <PostgresqlGeneralTab model={model} />}
        {model.activeTab === 'security' && <PostgresqlSecurityTab model={model} />}
        {model.activeTab === 'advanced' && <PostgresqlAdvancedTab model={model} />}

        <PostgresqlTreeOptions model={model} openAtFilter={openAtFilter} />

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

/** The footer's short test status: the server version and the tested database on success. */
function TestStatus({ model }: { model: PostgresqlFormModel }) {
  const state = model.testState;
  const engineName = (model.engine ?? POSTGRESQL_FORM).displayName;
  if (state.status === 'idle') return null;
  const [text, color] =
    state.status === 'testing'
      ? ['Testing…', 'var(--color-foreground-secondary)']
      : state.status === 'cancelled'
        ? ['Test cancelled', 'var(--color-foreground-secondary)']
        : state.status === 'failed'
          ? ['Connection failed', 'var(--color-error)']
          : [
              `Connected: ${engineName} ${state.serverVersion}, database ${state.database}`,
              'var(--color-success)'
            ];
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
