/**
 * Database Map's Add relationship. ATTACH, not construct: the controller is owned by the root's
 * modal child, keyed by the id this modal was opened with.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  AddRelationshipModalProps,
  addRelationshipModalController
} from '@renderer/features/modals/database/addRelationshipModal/addRelationshipModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdAdd, MdArrowForward } from 'react-icons/md';

type Api = CtrlApi<typeof addRelationshipModalController>;

export const AddRelationshipModal = (_props: Omit<AddRelationshipModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <AddRelationshipModalBound api={api} />;
};

const options = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

function AddRelationshipModalBound({ api }: { api: Api }) {
  const connectionName = useValue(api.connectionName);
  const collectionNames = useValue(api.collectionNames);
  const sourceCollection = useValue(api.sourceCollection);
  const sourcePath = useValue(api.sourcePath);
  const targetCollection = useValue(api.targetCollection);
  const targetPath = useValue(api.targetPath);
  const sourceFields = useValue(api.sourceFields);
  const targetFields = useValue(api.targetFields);
  const canAdd = useValue(api.canAdd);
  const submitting = useValue(api.submitting);
  const { words } = api;

  return (
    <Modal
      dismissable={!submitting}
      size="md"
      title="Add Relationship"
      data-testid="add-relationship-modal"
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: connectionName }, { label: api.dbName, highlight: true }]}
        />
        <FormSection title={words.source} icon={MdArrowForward}>
          <FormField label={words.collection}>
            <Select
              selectSize="sm"
              options={options(collectionNames)}
              value={sourceCollection}
              onChange={api.setSourceCollection}
              placeholder={words.pick}
              searchable
              data-testid="add-relationship-source-collection"
            />
          </FormField>
          <FormField label={words.field} description={words.fieldHint}>
            <Select
              selectSize="sm"
              options={options(sourceFields)}
              value={sourcePath}
              onChange={(value) => api.sourcePath.set(value)}
              placeholder={
                sourceCollection ? `Choose a ${words.field.toLowerCase()}` : `${words.pick} first`
              }
              disabled={!sourceCollection}
              searchable
              data-testid="add-relationship-source-field"
            />
          </FormField>
        </FormSection>
        <FormSection title="What it points at" icon={MdArrowForward}>
          <FormField label={words.collection}>
            <Select
              selectSize="sm"
              options={options(collectionNames)}
              value={targetCollection}
              onChange={api.setTargetCollection}
              placeholder={words.pick}
              searchable
              data-testid="add-relationship-target-collection"
            />
          </FormField>
          <FormField label={words.field} description={words.targetHint}>
            <Select
              selectSize="sm"
              options={options(targetFields)}
              value={targetPath}
              onChange={(value) => api.targetPath.set(value)}
              disabled={!targetCollection}
              searchable
              data-testid="add-relationship-target-field"
            />
          </FormField>
        </FormSection>
      </ModalContent>
      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button
          data-testid="add-relationship-submit"
          onClick={() => void api.submit()}
          disabled={!canAdd}
          loading={submitting}
          variant="primary"
          size="sm"
        >
          <MdAdd className="inline mr-1" size={14} />
          Add Relationship
        </Button>
      </ModalFooter>
    </Modal>
  );
}
