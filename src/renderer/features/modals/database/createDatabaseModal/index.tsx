/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  CreateDatabaseModalProps,
  createDatabaseModalController
} from '@renderer/features/modals/database/createDatabaseModal/createDatabaseModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import type React from 'react';
import { MdStorage } from 'react-icons/md';

/** `modalId` comes from the modal system's context, not from the caller. */
type CreateDatabaseModalOwnProps = Omit<CreateDatabaseModalProps, 'modalId'>;

export const CreateDatabaseModal = (_props: CreateDatabaseModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof createDatabaseModalController>>();
  if (api === null) return null;
  return <CreateDatabaseModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function CreateDatabaseModalBound({ api }: { api: CtrlApi<typeof createDatabaseModalController> }) {
  const dbName = useField(api.dbName);
  const collectionName = useField(api.collectionName);
  const canCreate = useValue(api.canCreate);
  const submitting = useValue(api.submitting);

  const submitOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && canCreate && !submitting) {
      api.submit();
    }
  };

  return (
    <Modal
      dismissable={!submitting}
      size="sm"
      title="Create Database"
      data-testid="create-database-modal"
    >
      <ModalContent>
        <ModalBreadcrumb segments={[{ label: api.connectionName }]} />

        <FormSection title="New Database" icon={MdStorage}>
          <FormField
            label="Database Name"
            description="Only letters, numbers, underscores, and hyphens allowed"
          >
            <Input
              data-testid="create-database-name"
              value={dbName.value}
              onChange={(e) => dbName.set(e.target.value)}
              placeholder="Enter database name..."
              autoFocus
              onKeyDown={submitOnEnter}
            />
          </FormField>
          <FormField
            label="Initial Collection"
            description="Optional — a collection is required to persist the database in MongoDB"
          >
            <Input
              data-testid="create-database-collection"
              value={collectionName.value}
              onChange={(e) => collectionName.set(e.target.value)}
              placeholder="_init"
              onKeyDown={submitOnEnter}
            />
          </FormField>
        </FormSection>
      </ModalContent>

      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button
          data-testid="create-database-submit"
          onClick={api.submit}
          disabled={submitting || !canCreate}
          variant="primary"
          size="sm"
        >
          <MdStorage className="inline mr-1" size={14} />
          {submitting ? 'Creating...' : 'Create Database'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
