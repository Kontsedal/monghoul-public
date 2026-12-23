import type { RedisFormTab } from '@renderer/features/modals/system/connectionModal/redis/redisForm.draft';
import type { RedisFormModel } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { memo, type ReactNode } from 'react';
import { MdSecurity, MdSettings, MdStorage } from 'react-icons/md';
import { ConnectionNameRow } from '../connectionModal.nameRow';
import { RedisAdvancedTab } from './redisForm.advancedTab';
import { RedisGeneralTab } from './redisForm.generalTab';
import { RedisSecurityTab } from './redisForm.securityTab';
import { RedisTestResult, redisTestLine } from './redisForm.testResult';

/** Brings a message that just appeared into view: a callback ref runs once, on mount. */
const scrollIntoViewRef = (element: HTMLDivElement | null): void => {
  element?.scrollIntoView?.({ block: 'nearest' });
};

const GENERAL_FIELDS = ['host', 'port', 'database', 'username'] as const;
const SECURITY_FIELDS = [
  'caPath',
  'clientCertPath',
  'clientKeyPath',
  'sshHost',
  'sshPort',
  'sshUsername',
  'sshPrivateKeyPath'
] as const;
const ADVANCED_FIELDS = ['connectTimeoutSeconds', 'queryTimeoutSeconds', 'scanCount'] as const;

/**
 * The Redis form's body: the header rows, the General, Security and Advanced tabs, the Test
 * result, and the footer with Test and Save, as the SQL form's (`postgresqlForm.view.tsx`). The
 * connection modal's shell renders it inside its `Modal`.
 */
export const RedisForm = memo(function RedisForm({
  model,
  databaseType
}: {
  model: RedisFormModel;
  databaseType?: ReactNode;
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
      data-provider="redis"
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
          onTabChange={(tab) => model.setActiveTab(tab as RedisFormTab)}
        />

        {model.activeTab === 'general' && <RedisGeneralTab model={model} />}
        {model.activeTab === 'security' && <RedisSecurityTab model={model} />}
        {model.activeTab === 'advanced' && <RedisAdvancedTab model={model} />}

        <RedisTestResult model={model} />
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

/** The footer's short test status. */
function TestStatus({ model }: { model: RedisFormModel }) {
  const state = model.testState;
  if (state.status === 'idle') return null;
  const [text, color] =
    state.status === 'testing'
      ? ['Testing…', 'var(--color-foreground-secondary)']
      : state.status === 'cancelled'
        ? ['Test cancelled', 'var(--color-foreground-secondary)']
        : state.status === 'failed'
          ? ['Connection failed', 'var(--color-error)']
          : [redisTestLine(state.answer), 'var(--color-success)'];
  return (
    <span
      className="min-w-0 truncate text-xs font-medium"
      style={{ color }}
      title={text}
      // The body block announces a passed or failed Test; the footer line only the others.
      role={state.status === 'succeeded' || state.status === 'failed' ? undefined : 'status'}
      data-testid="connection-test-status"
      data-test-status={state.status}
    >
      {text}
    </span>
  );
}
