/**
 * The connection delete confirmation. ATTACH, not construct: the controller is
 * owned by the root's modal child, keyed by the id this modal was opened with.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import {
  counted,
  type DeleteConnectionModalProps,
  type deleteConnectionModalController,
  titlesText
} from '@renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdDeleteOutline } from 'react-icons/md';

type Api = CtrlApi<typeof deleteConnectionModalController>;

export const DeleteConnectionModal = (_props: Omit<DeleteConnectionModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <DeleteConnectionModalBound api={api} />;
};

function DeleteConnectionModalBound({ api }: { api: Api }) {
  const ready = useValue(api.ready);
  const pins = useValue(api.pins);
  const favorites = useValue(api.favorites);
  const runningWork = useValue(api.runningWork);
  const closingTabs = useValue(api.closingTabs);
  const keptTabs = useValue(api.keptTabs);
  const tabsFailed = useValue(api.tabsFailed);
  const countsFailed = useValue(api.countsFailed);
  const connectionGone = useValue(api.connectionGone);
  const favoritesOptions = useValue(api.favoritesOptions);
  const chosenFavorites = useValue(api.chosenFavorites);
  const deleting = useValue(api.deleting);

  return (
    <Modal
      dismissable={!deleting}
      size="md"
      title="Delete Connection"
      data-testid="delete-connection-modal"
    >
      <ModalContent>
        <ModalBreadcrumb segments={[{ label: api.connectionName, highlight: true }]} />
        <div className="flex flex-col gap-4 text-xs leading-relaxed text-foreground-secondary">
          <div>
            <p className="m-0">This deletes the connection, and these go with it:</p>
            <ul className="m-0 mt-1 pl-4 list-disc" data-testid="delete-connection-goes">
              {pins > 0 && <li>{counted(pins, 'pinned item', 'pinned items')}</li>}
              <li>Its schema curation and Database Map data</li>
              {runningWork > 0 && (
                <li>
                  {counted(runningWork, 'running operation', 'running operations')}, which stop
                </li>
              )}
              {closingTabs.length > 0 && (
                <li>
                  {counted(closingTabs.length, 'tab that closes', 'tabs that close')}:{' '}
                  {titlesText(closingTabs)}
                </li>
              )}
            </ul>
          </div>
          <div>
            <p className="m-0">These stay:</p>
            <ul className="m-0 mt-1 pl-4 list-disc" data-testid="delete-connection-stays">
              {keptTabs.length > 0 && (
                <li>
                  {counted(keptTabs.length, 'query tab', 'query tabs')}, open with the connection
                  unavailable: {titlesText(keptTabs)}
                </li>
              )}
              <li>The query history</li>
            </ul>
          </div>
          {tabsFailed && <p className="m-0">The open tabs could not be read.</p>}
          {countsFailed && <p className="m-0">Some counts could not be read.</p>}
          {connectionGone && (
            <p className="m-0" role="alert">
              This connection was deleted.
            </p>
          )}
          {favorites > 0 && (
            <Select
              data-testid="delete-connection-favorites"
              label={`${counted(favorites, 'favorite query uses', 'favorite queries use')} this connection`}
              options={favoritesOptions}
              value={chosenFavorites}
              onChange={(value) => api.favoritesChoice.set(value)}
              selectSize="sm"
              disabled={deleting}
            />
          )}
        </div>
      </ModalContent>
      {/* Ghost Cancel, so the button that deletes is the heavier of the two (`confirmModal`). */}
      <ModalFooter onCancel={api.close} cancelVariant="ghost" loading={deleting}>
        <Button
          data-testid="delete-connection-submit"
          onClick={() => void api.submit()}
          loading={deleting}
          disabled={!ready}
          variant="danger"
          size="sm"
        >
          <MdDeleteOutline className="inline mr-1" size={14} />
          Delete Connection
        </Button>
      </ModalFooter>
    </Modal>
  );
}
