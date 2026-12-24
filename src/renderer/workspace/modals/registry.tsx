import { PickConnectionModal } from '@renderer/features/modals/query/pickConnectionModal';
import { ConnectionModal } from '@renderer/features/modals/system/connectionModal';
import { MODAL_CONTROLLER_LOADERS } from '@renderer/workspace/modals/controllerCatalog';
import { addModalController, modalController } from '@renderer/workspace/modals/controllerRegistry';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import { type ComponentType, createElement, type ReactNode } from 'react';

/**
 * Id → the modal's component, for each modal id.
 *
 * The map is typed `ComponentType<ModalPropsMap[K]>` per key, not `ComponentType<any>`. With
 * `any` the props contract would hold at every `openModal()` CALL SITE and never against the
 * component itself, so the two would be hand-kept duplicates: rename or add a required prop on one
 * side and everything still type-checks while the value arrives `undefined` at runtime.
 */
type ModalRegistry = {
  [K in keyof ModalPropsMap]?: ComponentType<ModalPropsMap[K]>;
};

/** Id → a load of the modal's component, with the same per-key props contract. */
type ModalViewLoaders = {
  [K in keyof ModalPropsMap]?: () => Promise<ComponentType<ModalPropsMap[K]>>;
};

/**
 * The windows that load at boot, statically imported so they paint on the click's commit: the
 * connection form (it opens at boot on a first run and is the most used) and `pick-connection` (a
 * palette target that favorites go through). Every other window loads on first open
 * (`viewLoaders`), and `ModalProvider` stacks it only once loaded, so there is no blank frame; no
 * `React.lazy`, which shows its fallback on each cold open.
 */
const registry: ModalRegistry = {
  // One component, two ids: `mode` tells them apart (mirrors the controller map).
  'add-connection': ConnectionModal,
  'edit-connection': ConnectionModal,
  'pick-connection': PickConnectionModal
};

/**
 * The windows that load on their first open, one dynamic import per window. The controller of
 * each loads beside it, from `MODAL_CONTROLLER_LOADERS` in `workspace/modals/controllerCatalog.ts`.
 * The two maps name the same ids, except `document-diff`, which has no controller
 * (`modalCatalogWiring.client.test.ts`).
 */
const viewLoaders: ModalViewLoaders = {
  'create-index': () =>
    import('@renderer/features/modals/collection/createIndexModal').then((m) => m.CreateIndexModal),
  'sql-create-table': () =>
    import('@renderer/features/modals/sql/createTableModal').then((m) => m.CreateTableModal),
  'sql-add-column': () =>
    import('@renderer/features/modals/sql/addColumnModal').then((m) => m.AddColumnModal),
  'create-collection': () =>
    import('@renderer/features/modals/collection/createCollectionModal').then(
      (m) => m.CreateCollectionModal
    ),
  'create-database': () =>
    import('@renderer/features/modals/database/createDatabaseModal').then(
      (m) => m.CreateDatabaseModal
    ),
  'rename-collection': () =>
    import('@renderer/features/modals/collection/renameCollectionModal').then(
      (m) => m.RenameCollectionModal
    ),
  'rename-database': () =>
    import('@renderer/features/modals/database/renameDatabaseModal').then(
      (m) => m.RenameDatabaseModal
    ),
  'rename-panel': () =>
    import('@renderer/features/modals/system/renamePanelModal').then((m) => m.RenamePanelModal),
  'add-relationship': () =>
    import('@renderer/features/modals/database/addRelationshipModal').then(
      (m) => m.AddRelationshipModal
    ),
  'delete-map': () =>
    import('@renderer/features/modals/database/deleteMapModal').then((m) => m.DeleteMapModal),
  'export-map-image': () =>
    import('@renderer/features/modals/database/exportMapImageModal').then(
      (m) => m.ExportMapImageModal
    ),
  'edit-favorite': () =>
    import('@renderer/features/modals/query/editFavoriteQueryModal').then(
      (m) => m.EditFavoriteQueryModal
    ),
  'validation-rules': () =>
    import('@renderer/features/modals/collection/validationRulesModal').then(
      (m) => m.ValidationRulesModal
    ),
  'delete-connection': () =>
    import('@renderer/features/modals/system/deleteConnectionModal').then(
      (m) => m.DeleteConnectionModal
    ),
  'postgresql-resource-details': () =>
    import('@renderer/features/modals/catalog/postgresqlDetailsModal').then(
      (m) => m.PostgresqlDetailsModal
    ),
  'clickhouse-resource-details': () =>
    import('@renderer/features/modals/catalog/clickhouseDetailsModal').then(
      (m) => m.ClickhouseDetailsModal
    ),
  'sqlite-resource-details': () =>
    import('@renderer/features/modals/catalog/sqliteDetailsModal').then(
      (m) => m.SqliteDetailsModal
    ),
  'redis-server-info': () =>
    import('@renderer/features/modals/catalog/redisServerInfoModal').then(
      (m) => m.RedisServerInfoModal
    ),
  'postgresql-value-inspector': () =>
    import('@renderer/features/modals/query/postgresqlValueInspector').then(
      (m) => m.PostgresqlValueInspector
    ),
  'user-editor': () => import('@renderer/features/modals/users/userModal').then((m) => m.UserModal),
  'role-editor': () => import('@renderer/features/modals/users/roleModal').then((m) => m.RoleModal),
  'atlas-api-keys': () =>
    import('@renderer/features/modals/atlas/atlasApiKeysModal').then((m) => m.AtlasApiKeysModal),
  'import-collection': () =>
    import('@renderer/features/modals/dataTransfer/importCollectionModal').then(
      (m) => m.ImportCollectionModal
    ),
  'import-into-collection': () =>
    import('@renderer/features/modals/dataTransfer/importIntoCollectionModal').then(
      (m) => m.ImportIntoCollectionModal
    ),
  'import-database': () =>
    import('@renderer/features/modals/dataTransfer/importDatabaseModal').then(
      (m) => m.ImportDatabaseModal
    ),
  'export-collection': () =>
    import('@renderer/features/modals/dataTransfer/exportCollectionModal').then(
      (m) => m.ExportCollectionModal
    ),
  'export-database': () =>
    import('@renderer/features/modals/dataTransfer/exportDatabaseModal').then(
      (m) => m.ExportDatabaseModal
    ),
  'export-query-progress': () =>
    import('@renderer/features/modals/dataTransfer/exportQueryProgressModal').then(
      (m) => m.ExportQueryProgressModal
    ),
  'analyze-schema': () =>
    import('@renderer/features/modals/collection/schemaModal').then((m) => m.SchemaModal),
  'generate-data': () =>
    import('@renderer/features/modals/dataTransfer/generateDataModal').then(
      (m) => m.GenerateDataModal
    ),
  'document-diff': () =>
    import('@renderer/features/modals/query/documentDiffModal').then((m) => m.DocumentDiffModal),
  'report-issue': () =>
    import('@renderer/features/modals/system/reportIssueModal').then((m) => m.ReportIssueModal),
  hotkeys: () =>
    import('@renderer/features/modals/system/hotkeysModal').then((m) => m.HotkeysModal),
  logs: () => import('@renderer/features/modals/system/logsModal').then((m) => m.LogsModal),
  'ai-activity': () =>
    import('@renderer/features/modals/system/aiActivityModal').then((m) => m.AiActivityModal),
  mcp: () => import('@renderer/features/modals/system/mcpModal').then((m) => m.MCPModal),
  snippets: () =>
    import('@renderer/features/modals/query/snippetsModal').then((m) => m.SnippetsModal)
};

/** The views of the windows that loaded on their first open. */
const loadedViews = new Map<string, ComponentType<Record<string, unknown>>>();

/** The loads that run now, so two opens of one window import its modules once. */
const loading = new Map<string, Promise<void>>();

/** The modal's element, or null for an unknown id or a window that is not loaded yet. */
export function resolveRegistryModal(id: string, props: Record<string, unknown>): ReactNode | null {
  const Component =
    (registry[id as keyof ModalPropsMap] as ComponentType<Record<string, unknown>> | undefined) ??
    loadedViews.get(id);
  if (!Component) return null;
  // No `Suspense`: the component is already here, so the modal paints on the same commit as the
  // push onto the stack.
  return createElement(Component, props);
}

/**
 * Loads the view and the controller of a window that loads on its first open, and adds both to
 * the catalogs. Null when there is nothing to wait for: a window that loads at boot, a window
 * already loaded, or an unknown id (the resolver then refuses it).
 *
 * A failed load is not kept, so the next open tries again, as the Cluster Monitor's `loadAdapter`
 * does. `ModalProvider` shows the failure with a Retry.
 *
 * The check reads the controller registry too, because a test resets it between cases while this
 * module keeps its views.
 */
export function loadRegistryModal(id: string): Promise<void> | null {
  const key = id as keyof ModalPropsMap;
  const loadView = viewLoaders[key] as
    | (() => Promise<ComponentType<Record<string, unknown>>>)
    | undefined;
  // `document-diff` has no controller: its view reads only its props.
  const loadController = MODAL_CONTROLLER_LOADERS[key];
  if (!loadView) return null;
  if (loadedViews.has(id) && (!loadController || modalController(id) !== undefined)) return null;
  const running = loading.get(id);
  if (running) return running;
  const load = Promise.all([loadView(), loadController?.()])
    .then(([view, controller]) => {
      loadedViews.set(id, view);
      if (controller) addModalController(key, controller);
    })
    .finally(() => loading.delete(id));
  loading.set(id, load);
  return load;
}
