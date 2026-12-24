/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type {
  PickConnectionModalProps,
  pickConnectionModalController
} from '@renderer/features/modals/query/pickConnectionModal/pickConnectionModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { FormField } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';

/** `modalId` comes from the modal system's context, not from the caller. */
type PickConnectionModalOwnProps = Omit<PickConnectionModalProps, 'modalId'>;

type Api = CtrlApi<typeof pickConnectionModalController>;

export const PickConnectionModal = (_props: PickConnectionModalOwnProps) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <PickConnectionModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function PickConnectionModalBound({ api }: { api: Api }) {
  const connectionId = useField(api.connectionId);
  const dbName = useValue(api.dbName);
  const keepConnection = useField(api.keepConnection);
  const connections = useValue(api.connections);
  const picked = useValue(api.pickedConnection);
  const canSubmit = useValue(api.canSubmit);
  const submitting = useValue(api.submitting);
  const intro = useValue(api.intro);
  const emptyText = useValue(api.emptyText);
  const favorite = useValue(api.favorite);
  const open = api.purpose === 'open';
  // A Redis saved command runs on a database number, and the words call it a saved command.
  const redis = favorite?.providerId === 'redis';
  const saved = redis ? 'saved command' : 'saved query';

  return (
    <Modal
      dismissable={!submitting}
      size="sm"
      title={open ? (redis ? 'Open Saved Command' : 'Open Saved Query') : 'Assign Connection'}
    >
      <ModalContent>
        <p className="text-xs text-foreground-secondary" data-testid="pick-connection-intro">
          {intro}
        </p>
        {connections.length === 0 ? (
          emptyText && (
            <p className="text-xs text-foreground-secondary" data-testid="pick-connection-none">
              {emptyText}
            </p>
          )
        ) : (
          <>
            <FormField label="Connection">
              <Select
                options={connections.map((connection) => ({
                  value: connection.id,
                  label: connection.name,
                  ...(connection.color ? { color: connection.color } : {})
                }))}
                value={picked?.id ?? connectionId.value}
                onChange={(value) => connectionId.set(value)}
                placeholder="Choose a connection"
                aria-label="Connection"
                selectSize="sm"
              />
            </FormField>
            <FormField
              label={redis ? 'Database number' : 'Database'}
              description={
                redis
                  ? 'The database the command runs against, from 0 to 65535.'
                  : 'The database the query runs against.'
              }
            >
              <Input
                value={dbName}
                onChange={(e) => api.setDbName(e.target.value)}
                placeholder={redis ? '0' : 'Database name'}
                aria-label="Database"
                data-testid="pick-connection-db"
              />
            </FormField>
            {open && (
              <Checkbox
                checked={keepConnection.value}
                onChange={(checked) => keepConnection.set(checked)}
                label={`Keep this connection for the ${saved}`}
              />
            )}
          </>
        )}
      </ModalContent>

      <ModalFooter onCancel={api.close} loading={submitting}>
        <Button
          onClick={api.submit}
          disabled={!canSubmit}
          variant="primary"
          size="sm"
          data-testid="pick-connection-submit"
        >
          {open ? 'Open' : 'Assign'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
