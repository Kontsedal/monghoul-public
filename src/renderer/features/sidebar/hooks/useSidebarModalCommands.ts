import type { MenuModalRequest, SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import type { useModals } from '@renderer/workspace/modals/modalSystem';
import { useEffect } from 'react';

/** Pushes the modal opens into the controller, which has no modal context of its own. */
export function useSidebarModalCommands(
  api: SidebarApi,
  openModal: ReturnType<typeof useModals>['openModal']
): void {
  // The pushed commands: the modal opens.
  useEffect(() => {
    api.openSchemaModalCommand.set(({ connectionId, dbName, collectionName }) =>
      openModal('analyze-schema', { connectionId, dbName, collectionName })
    );
  }, [api, openModal]);
  useEffect(() => {
    api.openCollectionCopyCommand.set(
      ({ connectionId, dbName, collectionName, targetConnectionId, targetDbName }) =>
        openModal('export-collection', {
          connectionId,
          dbName,
          collectionName,
          prefillTarget: { connectionId: targetConnectionId, dbName: targetDbName }
        })
    );
  }, [api, openModal]);
  useEffect(() => {
    api.openDatabaseCopyCommand.set(({ connectionId, dbName, targetConnectionId }) =>
      openModal('export-database', {
        connectionId,
        dbName,
        prefillTarget: { connectionId: targetConnectionId }
      })
    );
  }, [api, openModal]);
  useEffect(() => {
    api.openAddConnectionModalCommand.set(() => openModal('add-connection', { mode: 'add' }));
  }, [api, openModal]);

  /** The context menu's non-registry opens, in one effect: they all close over `openModal`. */
  useEffect(() => {
    api.openMenuModalCommand.set((request: MenuModalRequest) => {
      switch (request.kind) {
        case 'editConnection':
          openModal('edit-connection', {
            mode: 'edit',
            profile: request.profile,
            ...(request.section ? { section: request.section } : {})
          });
          return;
        case 'deleteConnection':
          openModal('delete-connection', {
            connectionId: request.connectionId,
            connectionName: request.connectionName
          });
          return;
        case 'importDatabase':
          openModal('import-database', { connectionId: request.connectionId, dbName: '' });
          return;
        case 'createDatabase':
          openModal('create-database', {
            connectionId: request.connectionId,
            connectionName: request.connectionName
          });
          return;
        case 'renameDatabase':
          openModal('rename-database', {
            connectionId: request.connectionId,
            connectionName: request.connectionName,
            currentDbName: request.currentDbName
          });
          return;
        case 'exportDatabase':
          openModal('export-database', {
            connectionId: request.connectionId,
            dbName: request.dbName
          });
          return;
        case 'importCollectionToDatabase':
          openModal('import-collection', {
            connectionId: request.connectionId,
            dbName: request.dbName
          });
          return;
        case 'createCollection':
          openModal('create-collection', {
            connectionId: request.connectionId,
            connectionName: request.connectionName,
            dbName: request.dbName
          });
          return;
        case 'exportCollection':
          openModal('export-collection', {
            connectionId: request.connectionId,
            dbName: request.dbName,
            collectionName: request.collectionName
          });
          return;
        case 'generateData':
          openModal('generate-data', {
            connectionId: request.connectionId,
            dbName: request.dbName,
            collectionName: request.collectionName
          });
          return;
        case 'renameCollection':
          openModal('rename-collection', {
            connectionId: request.connectionId,
            connectionName: request.connectionName,
            dbName: request.dbName,
            currentCollectionName: request.currentCollectionName
          });
          return;
        case 'importIntoCollection':
          openModal('import-into-collection', {
            connectionId: request.connectionId,
            dbName: request.dbName,
            collectionName: request.collectionName
          });
          return;
        case 'validationRules':
          openModal('validation-rules', {
            connectionId: request.connectionId,
            connectionName: request.connectionName,
            dbName: request.dbName,
            collectionName: request.collectionName
          });
          return;
      }
    });
  }, [api, openModal]);
}
