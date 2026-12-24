/**
 * Database Map's Delete Map. ATTACH, not construct: the controller is owned by the root's modal
 * child, keyed by the id this modal was opened with.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  DeleteMapModalProps,
  deleteMapModalController
} from '@renderer/features/modals/database/deleteMapModal/deleteMapModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdDeleteOutline } from 'react-icons/md';

type Api = CtrlApi<typeof deleteMapModalController>;

export const DeleteMapModal = (_props: Omit<DeleteMapModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <DeleteMapModalBound api={api} />;
};

function DeleteMapModalBound({ api }: { api: Api }) {
  const keepDecisions = useValue(api.keepDecisions);
  const deleting = useValue(api.deleting);

  return (
    <Modal dismissable={!deleting} size="md" title="Delete Map" data-testid="delete-map-modal">
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: api.connectionName }, { label: api.dbName, highlight: true }]}
        />
        <div className="flex flex-col gap-4">
          <p className="m-0 text-xs leading-relaxed text-foreground-secondary">
            This deletes the scans of {api.dbName} with their history, the references they found and
            the findings. The {api.dbName} database itself does not change.
          </p>
          {api.kept && (
            <Checkbox
              checked={keepDecisions}
              onChange={(keep) => api.keepDecisions.set(keep)}
              label="Keep your decisions"
              description={api.kept}
              data-testid="delete-map-keep"
            />
          )}
        </div>
      </ModalContent>
      {/* Ghost Cancel, so the button that deletes is the heavier of the two (`confirmModal`). */}
      <ModalFooter onCancel={api.close} cancelVariant="ghost" loading={deleting}>
        <Button
          data-testid="delete-map-submit"
          onClick={() => void api.submit()}
          loading={deleting}
          variant="danger"
          size="sm"
        >
          <MdDeleteOutline className="inline mr-1" size={14} />
          Delete Map
        </Button>
      </ModalFooter>
    </Modal>
  );
}
