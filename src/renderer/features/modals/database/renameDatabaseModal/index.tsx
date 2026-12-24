/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  RenameDatabaseModalProps,
  renameDatabaseModalController
} from '@renderer/features/modals/database/renameDatabaseModal/renameDatabaseModal.controller';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdDriveFileRenameOutline } from 'react-icons/md';

/** `modalId` comes from the modal system's context, not from the caller. */
type RenameDatabaseModalOwnProps = Omit<RenameDatabaseModalProps, 'modalId'>;

export const RenameDatabaseModal = (_props: RenameDatabaseModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof renameDatabaseModalController>>();
  if (api === null) return null;
  return <RenameDatabaseModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function RenameDatabaseModalBound({ api }: { api: CtrlApi<typeof renameDatabaseModalController> }) {
  const newDbName = useField(api.newDbName);
  const canRename = useValue(api.canRename);
  const renaming = useValue(api.renaming);
  const progress = useValue(api.renameProgress);

  return (
    /*
     * Locked while the rename runs, like every other long-task dialog. The footer shows the
     * copy's progress and its one way out, Cancel Rename.
     */
    <Modal dismissable={!renaming} size="md" title="Rename Database" data-testid="rename-modal">
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: api.connectionName }, { label: api.currentDbName, highlight: true }]}
        />

        <FormSection title="Database Name" icon={MdDriveFileRenameOutline}>
          <FormField label="Current Name">
            <Input value={api.currentDbName} disabled />
          </FormField>
          <FormField
            label="New Name"
            description="Only letters, numbers, underscores, and hyphens allowed"
          >
            <Input
              data-testid="rename-input"
              value={newDbName.value}
              onChange={(e) => newDbName.set(e.target.value)}
              placeholder="Enter new database name..."
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canRename && !renaming) {
                  api.submit();
                }
              }}
            />
          </FormField>
        </FormSection>

        {/* What a cancel leaves behind is named here, because Cancel is a button on this
            dialog and the answer decides whether the user presses it. */}
        <AlertBox variant="warning" title="Important:">
          This operation copies all collections to a new database and then drops the old one. It may
          take some time for large databases. Cancelling stops the copy and leaves "
          {api.currentDbName}" untouched, with a partial copy under the new name to remove.
        </AlertBox>
      </ModalContent>

      {/* While the copy runs, the footer is its progress and its one cancel. `danger`, because a
          cancel leaves the partial copy the warning above names. */}
      <ModalFooter
        onCancel={api.close}
        task={
          renaming
            ? {
                cancelLabel: 'Cancel Rename',
                onCancel: api.cancel,
                progress,
                cancelTestId: 'rename-cancel'
              }
            : undefined
        }
      >
        <Button
          data-testid="rename-submit"
          onClick={api.submit}
          disabled={!canRename}
          variant="primary"
          size="sm"
        >
          <MdDriveFileRenameOutline className="inline mr-1" size={14} />
          Rename Database
        </Button>
      </ModalFooter>
    </Modal>
  );
}
