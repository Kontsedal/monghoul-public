/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  RenamePanelModalProps,
  renamePanelModalController
} from '@renderer/features/modals/system/renamePanelModal/renamePanelModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdDriveFileRenameOutline } from 'react-icons/md';

/** `modalId` comes from the modal system's context, not from the caller. */
type RenamePanelModalOwnProps = Omit<RenamePanelModalProps, 'modalId'>;

export const RenamePanelModal = (_props: RenamePanelModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof renamePanelModalController>>();
  if (api === null) return null;
  return <RenamePanelModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function RenamePanelModalBound({ api }: { api: CtrlApi<typeof renamePanelModalController> }) {
  const name = useField(api.name);
  const canRename = useValue(api.canRename);
  const submitting = useValue(api.submitting);

  return (
    <Modal dismissable={!submitting} size="sm" title="Rename Panel" data-testid="rename-modal">
      <ModalContent>
        <FormSection title="Panel Name" icon={MdDriveFileRenameOutline}>
          <FormField label="Name" description="Maximum 100 characters">
            <Input
              data-testid="rename-input"
              value={name.value}
              onChange={(e) => name.set(e.target.value)}
              placeholder="Enter panel name..."
              autoFocus
              maxLength={100}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canRename && !submitting) {
                  api.submit();
                }
              }}
            />
          </FormField>
        </FormSection>
      </ModalContent>

      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button
          data-testid="rename-submit"
          onClick={api.submit}
          disabled={submitting || !canRename}
          variant="primary"
          size="sm"
        >
          <MdDriveFileRenameOutline className="inline mr-1" size={14} />
          {submitting ? 'Renaming...' : 'Rename'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
