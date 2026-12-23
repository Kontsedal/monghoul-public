/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  RenameCollectionModalProps,
  renameCollectionModalController
} from '@renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller';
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

/** The note under the form: MongoDB's, or what a SQL rename keeps and what it breaks. */
function renameNote(sqlKind: string | undefined, sqlProvider: string | undefined): string {
  if (sqlKind === undefined) {
    return "This operation uses MongoDB's native rename command and is typically fast. All documents and indexes will be preserved.";
  }
  // A ClickHouse view keeps the name of the table it reads as text.
  if (sqlProvider === 'clickhouse' && sqlKind === 'database') {
    return 'The tables move with the database. Views, dictionaries, queries and drafts that name the old database stop working. Only an Atomic database can be renamed; the server says so for another engine.';
  }
  // SQLite changes the table's name in the views, triggers and foreign keys that name it.
  if (sqlProvider === 'sqlite') {
    return 'The rows, indexes and triggers stay. SQLite changes the name in the views, triggers and foreign keys that name the table. Queries and drafts that name the old one stop working.';
  }
  if (sqlProvider === 'clickhouse') {
    return 'The data stays. ClickHouse does not change the old name in views, materialized views, dictionaries and queries that read this object, so they stop working until you change them.';
  }
  if (sqlKind === 'schema') {
    return 'The objects in the schema keep their data and move with it. Queries, drafts, functions and search_path settings that name the old schema stop working.';
  }
  return 'The rows, indexes and constraints stay. Views that read it follow the new name. Queries and drafts that name the old one stop working.';
}

/** `modalId` comes from the modal system's context, not from the caller. */
type RenameCollectionModalOwnProps = Omit<RenameCollectionModalProps, 'modalId'>;

export const RenameCollectionModal = (_props: RenameCollectionModalOwnProps) => {
  const api = useModalApi<CtrlApi<typeof renameCollectionModalController>>();
  if (api === null) return null;
  return <RenameCollectionModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function RenameCollectionModalBound({
  api
}: {
  api: CtrlApi<typeof renameCollectionModalController>;
}) {
  const newCollectionName = useField(api.newCollectionName);
  const canRename = useValue(api.canRename);
  const submitting = useValue(api.submitting);
  const problem = useValue(api.problem);
  const sql = api.sqlKind !== undefined;
  const noun = api.noun;
  const typed = newCollectionName.value !== api.currentCollectionName;

  return (
    <Modal dismissable={!submitting} size="md" title={`Rename ${noun}`} data-testid="rename-modal">
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: api.connectionName },
            { label: api.dbName },
            { label: api.currentCollectionName, highlight: true }
          ]}
        />

        <FormSection title={`${noun} Name`} icon={MdDriveFileRenameOutline}>
          <FormField label="Database">
            <Input value={api.dbName} disabled />
          </FormField>
          <FormField label="Current Name">
            <Input value={api.currentCollectionName} disabled />
          </FormField>
          <FormField
            label="New Name"
            description={
              api.sqlProvider === 'clickhouse'
                ? 'Any character is allowed: the name is quoted. The server checks the length.'
                : api.sqlProvider === 'sqlite'
                  ? 'Any character is allowed: the name is quoted. A name cannot start with sqlite_.'
                  : sql
                    ? 'Up to 63 bytes. Any character is allowed: the name is quoted.'
                    : 'Only letters, numbers, underscores, dots, and hyphens allowed'
            }
            {...(sql && typed && problem !== null ? { error: problem } : {})}
          >
            <Input
              data-testid="rename-input"
              value={newCollectionName.value}
              onChange={(e) => newCollectionName.set(e.target.value)}
              placeholder={`Enter new ${noun.toLowerCase()} name...`}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canRename && !submitting) {
                  api.submit();
                }
              }}
            />
          </FormField>
        </FormSection>

        <AlertBox variant="info" title="Note:">
          {renameNote(api.sqlKind, api.sqlProvider)}
        </AlertBox>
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
          {submitting ? 'Renaming...' : `Rename ${noun}`}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
