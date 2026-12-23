/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  EditFavoriteQueryModalProps,
  editFavoriteQueryModalController
} from '@renderer/features/modals/query/editFavoriteQueryModal/editFavoriteQueryModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Textarea } from '@renderer/primitives/form/textarea';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdBookmark, MdDriveFileRenameOutline } from 'react-icons/md';

/** `modalId` comes from the modal system's context, not from the caller. */
type EditFavoriteQueryModalOwnProps = Omit<EditFavoriteQueryModalProps, 'modalId'>;

export const EditFavoriteQueryModal = (_props: EditFavoriteQueryModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof editFavoriteQueryModalController>>();
  if (api === null) return null;
  return <EditFavoriteQueryModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function EditFavoriteQueryModalBound({
  api
}: {
  api: CtrlApi<typeof editFavoriteQueryModalController>;
}) {
  const newName = useField(api.newName);
  const newDescription = useField(api.newDescription);
  const canSave = useValue(api.canSave);
  const submitting = useValue(api.submitting);

  return (
    <Modal dismissable={!submitting} size="sm" title="Edit Favorite Query">
      <ModalContent>
        <div
          className="flex items-center gap-2 px-3 py-1.5 rounded border"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)'
          }}
        >
          <MdBookmark
            size={14}
            style={{ color: api.connectionColor || 'var(--color-warning)' }}
            className="shrink-0"
          />
          <span
            className="text-xs font-medium"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {api.connectionName}
          </span>
        </div>

        <FormSection title="Favorite Query" icon={MdDriveFileRenameOutline}>
          <FormField label="Name" description={`Maximum ${api.maxNameLength} characters`}>
            <Input
              value={newName.value}
              onChange={(e) => newName.set(e.target.value)}
              placeholder="Enter a name..."
              autoFocus
              maxLength={api.maxNameLength}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canSave && !submitting) {
                  api.submit();
                }
              }}
            />
          </FormField>
          {/*
            No Enter-to-submit here: Enter is a newline in a textarea, and a description is the
            field where somebody writes two sentences.
          */}
          <FormField
            label="Description"
            description="Optional. What this query is for, shown in the command palette."
          >
            <Textarea
              value={newDescription.value}
              onChange={(e) => newDescription.set(e.target.value)}
              placeholder="Yesterday's failed orders, for the morning check..."
              maxLength={api.maxDescriptionLength}
              rows={3}
            />
          </FormField>
        </FormSection>
      </ModalContent>

      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button onClick={api.submit} disabled={submitting || !canSave} variant="primary" size="sm">
          <MdDriveFileRenameOutline className="inline mr-1" size={14} />
          {submitting ? 'Saving...' : 'Save'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
