import type {
  ConnectionModalController,
  TabType
} from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { type ModalTab, ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

/** Brings a message that just appeared into view: a callback ref runs once, on mount. */
const scrollIntoViewRef = (element: HTMLDivElement | null): void => {
  element?.scrollIntoView?.({ block: 'nearest' });
};

import { MdFilterList, MdSecurity, MdSettings, MdStorage } from 'react-icons/md';
import { ConnectionNameRow } from '../connectionModal.nameRow';
import { TreeFilterBound } from '../treeFilter/treeFilterBound';
import { AdvancedTab } from './connectionModal.advancedTab';
import { EveryDatabaseRule } from './connectionModal.everyDatabase';
import { GeneralTab } from './connectionModal.generalTab';
import { SecurityTab } from './connectionModal.securityTab';
import { TestStatusLine } from './connectionModal.testStatus';

type Controller = ConnectionModalController;

/**
 * The MongoDB form's body: the header rows, the tabs and the footer. The connection modal's
 * shell renders it inside its one `Modal`; `databaseType` is the shell's
 * Database type row, placed before the name.
 */
export const ConnectionModalForm = memo(function ConnectionModalForm({
  controller: ctrl,
  databaseType,
  openAtFilter = false
}: {
  controller: Controller;
  databaseType?: ReactNode;
  /** Open with what the tree shows open and in view. */
  openAtFilter?: boolean;
}) {
  const tabs: ModalTab[] = [
    {
      key: 'general',
      label: 'General',
      icon: MdStorage,
      hasError: ctrl.generalHasError,
      testId: 'connection-tab-general'
    },
    {
      key: 'security',
      label: 'Security',
      icon: MdSecurity,
      indicator: ctrl.securityActive,
      testId: 'connection-tab-security'
    },
    {
      key: 'advanced',
      label: 'Advanced',
      icon: MdSettings,
      indicator: ctrl.advancedActive,
      testId: 'connection-tab-advanced'
    }
  ];

  return (
    <form
      onSubmit={ctrl.handleSubmit}
      className="flex flex-col flex-1 min-h-0"
      data-testid="connection-modal"
    >
      <ModalContent>
        {ctrl.profileDeleted && (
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
        {/* `role="alert"` and scrolled into view: the message is the one answer to a Save that
        another window overtook, and the user may be scrolled down a tab. */}
        {ctrl.staleSave && (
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
                  onClick={ctrl.reloadProfile}
                  disabled={ctrl.reloading}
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
          name={ctrl.name}
          onNameChange={ctrl.setName}
          error={ctrl.errors.name}
          color={ctrl.color}
          onColorChange={ctrl.setColor}
        />

        <ModalTabBar
          ariaLabel="Connection settings"
          tabs={tabs}
          activeTab={ctrl.activeTab}
          onTabChange={(t) => ctrl.setActiveTab(t as TabType)}
        />

        {ctrl.activeTab === 'general' && <GeneralTab ctrl={ctrl} />}

        {ctrl.activeTab === 'security' && <SecurityTab ctrl={ctrl} />}

        {ctrl.activeTab === 'advanced' && <AdvancedTab ctrl={ctrl} />}

        {/*
            One `Disclosure` for what the connection tree shows, as the SQL forms have it:
            the tree select, then MongoDB's every-database collection rule.
          */}
        <TreeSection ctrl={ctrl} openAtFilter={openAtFilter} />
      </ModalContent>

      <ModalFooter
        onCancel={ctrl.handleCancel}
        loading={ctrl.isLoading}
        leftContent={
          <>
            {ctrl.testStatus === 'testing' ? (
              <Button
                type="button"
                variant="secondary"
                onClick={ctrl.handleCancelRequest}
                size="sm"
              >
                Cancel
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                onClick={ctrl.handleTestConnection}
                disabled={ctrl.isLoading}
                size="sm"
                data-testid="connection-test-btn"
              >
                Test Connection
              </Button>
            )}
            {ctrl.testStatus === 'testing' && ctrl.signIn.waitingAt !== null && (
              <Button
                type="button"
                variant="secondary"
                onClick={ctrl.signIn.openPageAgain}
                size="sm"
                data-testid="connection-sign-in-open-again"
              >
                Open the page again
              </Button>
            )}
            <TestStatusLine testStatus={ctrl.testStatus} signIn={ctrl.signIn} />
          </>
        }
      >
        <Button
          type="submit"
          variant="primary"
          loading={ctrl.isLoading}
          disabled={ctrl.profileDeleted}
          size="sm"
          data-testid="connection-save-btn"
        >
          {ctrl.mode === 'add' ? 'Create Connection' : 'Save Changes'}
        </Button>
      </ModalFooter>
    </form>
  );
});

/** The MongoDB form in its own modal, as the view tests and the stories of one form render it. */
export const ConnectionModalView = memo(function ConnectionModalView({
  controller
}: {
  controller: Controller;
}) {
  return (
    <Modal
      dismissable={controller.dismissable}
      title={controller.mode === 'add' ? 'Create Connection' : 'Edit Connection'}
      size="lg"
    >
      <ConnectionModalForm controller={controller} />
    </Modal>
  );
});

/**
 * The tree select and the every-database rule. A row the rule hides opens the rule's section and
 * brings it into view. `openAtFilter` opens the section when the form opens at it.
 */
function TreeSection({
  ctrl,
  openAtFilter
}: {
  ctrl: ConnectionModalController;
  openAtFilter: boolean;
}) {
  const [everyOpen, setEveryOpen] = useState(ctrl.filteredCollections.length > 0);
  const everyRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (openAtFilter) sectionRef.current?.scrollIntoView({ block: 'start' });
  }, [openAtFilter]);
  const mode = ctrl.collectionFilterMode;
  const everyDatabase = useMemo(
    () => ({
      mode,
      reveal: () => {
        setEveryOpen(true);
        requestAnimationFrame(() => everyRef.current?.scrollIntoView({ block: 'nearest' }));
      }
    }),
    [mode]
  );
  return (
    <div ref={sectionRef}>
      <Disclosure
        summary="What the Tree Shows"
        variant="heading"
        icon={MdFilterList}
        defaultOpen={openAtFilter}
        data-testid="connection-display-options"
      >
        <div className="space-y-3">
          <TreeFilterBound editor={ctrl.treeFilter} everyDatabase={everyDatabase} />
          <EveryDatabaseRule
            ref={everyRef}
            ctrl={ctrl}
            open={everyOpen}
            onOpenChange={setEveryOpen}
          />
        </div>
      </Disclosure>
    </div>
  );
}
