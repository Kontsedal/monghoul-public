/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  CreateCollectionModalProps,
  createCollectionModalController
} from '@renderer/features/modals/collection/createCollectionModal/createCollectionModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdTableChart } from 'react-icons/md';

/** `modalId` comes from the modal system's context, not from the caller. */
type CreateCollectionModalOwnProps = Omit<CreateCollectionModalProps, 'modalId'>;

export const CreateCollectionModal = (_props: CreateCollectionModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof createCollectionModalController>>();
  if (api === null) return null;
  return <CreateCollectionModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function CreateCollectionModalBound({
  api
}: {
  api: CtrlApi<typeof createCollectionModalController>;
}) {
  const name = useField(api.collectionName);
  const canCreate = useValue(api.canCreate);
  const submitting = useValue(api.submitting);

  return (
    <Modal
      dismissable={!submitting}
      size="sm"
      title="Create Collection"
      data-testid="create-collection-modal"
    >
      <ModalContent>
        <ModalBreadcrumb segments={[{ label: api.connectionName }, { label: api.dbName }]} />

        <FormSection title="New Collection" icon={MdTableChart}>
          <FormField
            label="Collection Name"
            description="Only letters, numbers, underscores, hyphens, and dots allowed"
          >
            <Input
              data-testid="create-collection-name"
              value={name.value}
              onChange={(e) => name.set(e.target.value)}
              placeholder="Enter collection name..."
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canCreate && !submitting) {
                  api.submit();
                }
              }}
            />
          </FormField>
        </FormSection>
      </ModalContent>

      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button
          data-testid="create-collection-submit"
          onClick={api.submit}
          disabled={submitting || !canCreate}
          variant="primary"
          size="sm"
        >
          <MdTableChart className="inline mr-1" size={14} />
          {submitting ? 'Creating...' : 'Create Collection'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
