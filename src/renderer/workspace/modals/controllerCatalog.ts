/**
 * Every modal's controller. Separate from `controllerRegistry.ts` so nothing in the tree names it:
 * the app's entry installs it (`workspace/modals/install.tsx`), which keeps test roots from loading every
 * modal controller and Monaco.
 *
 * `MODAL_CONTROLLERS` holds the boot windows; `MODAL_CONTROLLER_LOADERS` the rest, one dynamic
 * import each, as `workspace/modals/registry.tsx` splits the views. A loader is not `React.lazy`: the
 * registry awaits view and controller before the window is stacked, so it paints whole.
 */

import type { ControllerDef } from '@kontsedal/olas-core';
import { pickConnectionModalController } from '@renderer/features/modals/query/pickConnectionModal/pickConnectionModal.controller';
import { connectionModalShellController } from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import type { ModalControllerMap } from '@renderer/workspace/modals/controllerRegistry';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';

/** The windows that load at boot. `workspace/modals/registry.tsx` says why each one does. */
export const MODAL_CONTROLLERS: ModalControllerMap = {
  // One shell, two ids: `mode` tells them apart.
  'add-connection': connectionModalShellController,
  'edit-connection': connectionModalShellController,
  'pick-connection': pickConnectionModalController
};

/** A window's controller, loaded on its first open. */
export type ModalControllerLoader = () => Promise<ControllerDef<unknown, unknown>>;

/** The windows that load on their first open, one controller module each. */
export const MODAL_CONTROLLER_LOADERS: Partial<Record<keyof ModalPropsMap, ModalControllerLoader>> =
  {
    'create-collection': () =>
      import(
        '@renderer/features/modals/collection/createCollectionModal/createCollectionModal.controller'
      ).then((m) => m.createCollectionModalController),
    'create-database': () =>
      import(
        '@renderer/features/modals/database/createDatabaseModal/createDatabaseModal.controller'
      ).then((m) => m.createDatabaseModalController),
    'create-index': () =>
      import(
        '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller'
      ).then((m) => m.createIndexController),
    'sql-create-table': () =>
      import('@renderer/features/modals/sql/createTableModal/createTableModal.controller').then(
        (m) => m.createTableModalController
      ),
    'sql-add-column': () =>
      import('@renderer/features/modals/sql/addColumnModal/addColumnModal.controller').then(
        (m) => m.addColumnModalController
      ),
    'rename-collection': () =>
      import(
        '@renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller'
      ).then((m) => m.renameCollectionModalController),
    'rename-database': () =>
      import(
        '@renderer/features/modals/database/renameDatabaseModal/renameDatabaseModal.controller'
      ).then((m) => m.renameDatabaseModalController),
    'rename-panel': () =>
      import('@renderer/features/modals/system/renamePanelModal/renamePanelModal.controller').then(
        (m) => m.renamePanelModalController
      ),
    'add-relationship': () =>
      import(
        '@renderer/features/modals/database/addRelationshipModal/addRelationshipModal.controller'
      ).then((m) => m.addRelationshipModalController),
    'delete-map': () =>
      import('@renderer/features/modals/database/deleteMapModal/deleteMapModal.controller').then(
        (m) => m.deleteMapModalController
      ),
    'export-map-image': () =>
      import(
        '@renderer/features/modals/database/exportMapImageModal/exportMapImageModal.controller'
      ).then((m) => m.exportMapImageModalController),
    'edit-favorite': () =>
      import(
        '@renderer/features/modals/query/editFavoriteQueryModal/editFavoriteQueryModal.controller'
      ).then((m) => m.editFavoriteQueryModalController),
    'validation-rules': () =>
      import(
        '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller'
      ).then((m) => m.validationRulesController),
    'delete-connection': () =>
      import(
        '@renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller'
      ).then((m) => m.deleteConnectionModalController),
    'postgresql-resource-details': () =>
      import(
        '@renderer/features/modals/catalog/postgresqlDetailsModal/postgresqlDetailsModal.controller'
      ).then((m) => m.postgresqlDetailsModalController),
    'clickhouse-resource-details': () =>
      import(
        '@renderer/features/modals/catalog/clickhouseDetailsModal/clickhouseDetailsModal.controller'
      ).then((m) => m.clickhouseDetailsModalController),
    'sqlite-resource-details': () =>
      import(
        '@renderer/features/modals/catalog/sqliteDetailsModal/sqliteDetailsModal.controller'
      ).then((m) => m.sqliteDetailsModalController),
    'redis-server-info': () =>
      import(
        '@renderer/features/modals/catalog/redisServerInfoModal/redisServerInfoModal.controller'
      ).then((m) => m.redisServerInfoModalController),
    'postgresql-value-inspector': () =>
      import(
        '@renderer/features/modals/query/postgresqlValueInspector/postgresqlValueInspector.controller'
      ).then((m) => m.postgresqlValueInspectorController),
    'user-editor': () =>
      import('@renderer/features/modals/users/userModal/userModal.controller').then(
        (m) => m.userModalController
      ),
    'role-editor': () =>
      import('@renderer/features/modals/users/roleModal/roleModal.controller').then(
        (m) => m.roleModalController
      ),
    'atlas-api-keys': () =>
      import('@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller').then(
        (m) => m.atlasApiKeysController
      ),
    'import-collection': () =>
      import(
        '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller'
      ).then((m) => m.importCollectionController),
    'import-into-collection': () =>
      import(
        '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller'
      ).then((m) => m.importIntoCollectionController),
    'import-database': () =>
      import(
        '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller'
      ).then((m) => m.importDatabaseController),
    'export-collection': () =>
      import(
        '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller'
      ).then((m) => m.exportCollectionController),
    'export-database': () =>
      import(
        '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller'
      ).then((m) => m.exportDatabaseController),
    'export-query-progress': () =>
      import(
        '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller'
      ).then((m) => m.exportQueryProgressController),
    'analyze-schema': () =>
      import('@renderer/features/modals/collection/schemaModal/schemaModal.controller').then(
        (m) => m.schemaModalController
      ),
    'generate-data': () =>
      import(
        '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller'
      ).then((m) => m.generateDataController),
    'report-issue': () =>
      import('@renderer/features/modals/system/reportIssueModal/reportIssueModal.controller').then(
        (m) => m.reportIssueModalController
      ),
    hotkeys: () =>
      import('@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller').then(
        (m) => m.hotkeysModalController
      ),
    logs: () =>
      import('@renderer/features/modals/system/logsModal/logsModal.controller').then(
        (m) => m.logsModalController
      ),
    'ai-activity': () =>
      import('@renderer/features/modals/system/aiActivityModal/aiActivityModal.controller').then(
        (m) => m.aiActivityModalController
      ),
    mcp: () =>
      import('@renderer/features/modals/system/mcpModal/mcpModal.controller').then(
        (m) => m.mcpModalController
      ),
    snippets: () =>
      import('@renderer/features/modals/query/snippetsModal/snippetsModal.controller').then(
        (m) => m.snippetsModalController
      )
  };
