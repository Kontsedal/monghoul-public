/**
 * The sidebar actions: the descriptor of every row of the connection tree's menus, for every
 * engine. `sidebar.menu.ts` builds each row from its descriptor and
 * registers the handler of each ID.
 */
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import type { ContextMenuTarget } from '../sidebar.targets';
/** The kinds of row a connection-tree menu opens on. */
export type SidebarTargetKind = ContextMenuTarget['type'];

/** A sidebar action: its target is the row the menu was opened on, captured at the open. */
type Descriptor = ActionDescriptor<SidebarTargetKind, ContextMenuTarget>;

const SIDEBAR_ACTIONS: readonly Descriptor[] = [
  // A SQL root connects too.
  {
    id: 'profile.connect',
    label: 'Connect',
    icon: 'connect',
    targets: ['connection', 'postgresqlRoot', 'clickhouseRoot', 'sqliteRoot', 'redisRoot']
  },
  {
    id: 'profile.disconnect',
    label: 'Disconnect',
    icon: 'disconnect',
    targets: ['connection', 'postgresqlRoot', 'clickhouseRoot', 'sqliteRoot', 'redisRoot']
  },
  // A MONGODB-OIDC connection's Sign Out: the sidecar forgets the sign-in and disconnects.
  {
    id: 'mongodb.oidc.signOut',
    label: 'Sign Out',
    icon: 'disconnect',
    targets: ['connection']
  },
  {
    id: 'profile.edit',
    label: 'Edit Connection',
    icon: 'edit',
    targets: ['connection', 'postgresqlRoot', 'clickhouseRoot', 'sqliteRoot', 'redisRoot']
  },
  {
    id: 'profile.delete',
    label: 'Delete Connection',
    icon: 'delete',
    targets: ['connection', 'postgresqlRoot', 'clickhouseRoot', 'sqliteRoot', 'redisRoot'],
    danger: true
  },
  // Refresh All: every open level of the connection lists the server again.
  {
    id: 'catalog.refreshAll',
    label: 'Refresh All',
    icon: 'refresh',
    targets: ['connection', 'postgresqlRoot', 'clickhouseRoot', 'sqliteRoot', 'redisRoot']
  },
  {
    id: 'catalog.refresh',
    label: 'Refresh',
    icon: 'refresh',
    targets: [
      'connection',
      'database',
      'indexes',
      'postgresqlRoot',
      'postgresqlDatabase',
      'postgresqlSchema',
      'postgresqlGroup',
      'postgresqlObject',
      'clickhouseRoot',
      'clickhouseDatabase',
      'clickhouseObject',
      'sqliteRoot',
      'sqliteObject',
      'redisRoot',
      'redisDatabase'
    ]
  },
  {
    id: 'mongodb.clusterMonitor.open',
    label: 'Cluster Monitor',
    icon: 'monitor',
    featureId: 'ctx.sidebar.clusterMonitor',
    targets: ['connection']
  },
  {
    // The Cluster Monitor of an engine other than MongoDB, on the connection's root row.
    // MongoDB keeps its own row above.
    id: 'clusterMonitor.open',
    label: 'Cluster Monitor',
    icon: 'monitor',
    featureId: 'ctx.sidebar.clusterMonitor',
    targets: ['postgresqlRoot', 'clickhouseRoot', 'redisRoot']
  },
  { id: 'mongodb.users.open', label: 'Manage Users', icon: 'users', targets: ['connection'] },
  {
    id: 'mongodb.database.create',
    label: 'Create Database',
    icon: 'create',
    targets: ['connection']
  },
  {
    id: 'mongodb.database.import',
    label: 'Import Database',
    icon: 'import',
    featureId: 'ctx.sidebar.import',
    targets: ['connection']
  },
  {
    id: 'mongodb.collection.create',
    label: 'Create Collection',
    icon: 'create',
    targets: ['database']
  },
  // The SQL table dialogs: Create Table where a table goes, as MongoDB's Create
  // Collection, and the table rows below. Each opens a dialog that shows the statement it runs.
  {
    id: 'sql.table.create',
    featureId: 'ctx.sidebar.createTable',
    label: 'Create Table',
    icon: 'create',
    targets: ['sqliteRoot', 'postgresqlSchema', 'postgresqlDatabase', 'clickhouseDatabase']
  },
  {
    id: 'sql.table.addColumn',
    featureId: 'ctx.sidebar.createTable',
    label: 'Add Column',
    icon: 'create',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  {
    id: 'sql.table.createIndex',
    featureId: 'ctx.sidebar.createIndex',
    label: 'Create Index',
    icon: 'index',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  {
    id: 'sql.table.createLike',
    featureId: 'ctx.sidebar.createTable',
    label: 'Create Table Like This',
    icon: 'clone',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  // A Copy as submenu's rows: the row passes its verb (`CopyVerb`) as the arg.
  {
    id: 'sql.table.copyAs',
    featureId: 'ctx.sidebar.copyAs',
    label: 'Copy as',
    icon: 'copy',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  // A Maintenance submenu's rows: the row passes its command (`MaintenanceVerb`) as the arg.
  {
    id: 'sql.table.maintenance',
    featureId: 'ctx.sidebar.maintenance',
    label: 'Maintenance',
    icon: 'settings',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  {
    id: 'mongodb.database.importCollection',
    label: 'Import Collection',
    icon: 'import',
    featureId: 'ctx.sidebar.import',
    targets: ['database']
  },
  {
    id: 'mongodb.database.export',
    label: 'Export Database',
    icon: 'export',
    featureId: 'ctx.sidebar.export',
    targets: ['database']
  },
  {
    // The keybinding `CommandId` that names the action is its ID.
    id: 'databaseMap.open',
    label: 'Database Map',
    icon: 'map',
    featureId: 'ctx.sidebar.databaseMap',
    targets: ['database', 'postgresqlDatabase', 'clickhouseDatabase', 'sqliteRoot']
  },
  {
    id: 'mongodb.database.calculateSize',
    label: 'Calculate Size',
    icon: 'size',
    featureId: 'ctx.sidebar.stats',
    targets: ['database']
  },
  {
    id: 'catalog.copyIdentifier',
    label: 'Copy Name',
    icon: 'copy',
    targets: [
      'database',
      'collection',
      'postgresqlDatabase',
      'postgresqlSchema',
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseDatabase',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin',
      'redisDatabase',
      'redisPin'
    ]
  },
  {
    // A SQL relation's CREATE text; PostgreSQL's menus offer it on relations.
    id: 'catalog.copyDdl',
    featureId: 'ctx.sidebar.copyDdl',
    label: 'Copy DDL',
    icon: 'copy',
    targets: [
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin'
    ]
  },
  { id: 'mongodb.database.rename', label: 'Rename', icon: 'rename', targets: ['database'] },
  {
    id: 'mongodb.database.drop',
    label: 'Drop Database',
    icon: 'drop',
    targets: ['database'],
    danger: true
  },
  { id: 'mongodb.collection.open', label: 'Open', icon: 'open', targets: ['collection'] },
  {
    id: 'mongodb.collection.openSnippet',
    label: 'Open Snippet',
    icon: 'snippet',
    featureId: 'ctx.sidebar.snippets',
    targets: ['collection']
  },
  {
    id: 'snippets.customize',
    label: 'Customize Snippets',
    icon: 'settings',
    featureId: 'ctx.sidebar.snippets',
    targets: ['collection']
  },
  {
    id: 'mongodb.schema.open',
    label: 'Schema',
    icon: 'schema',
    featureId: 'ctx.sidebar.analyzeSchema',
    targets: ['collection', 'schema']
  },
  {
    id: 'mongodb.databaseMap.showCollection',
    label: 'Show on Database Map',
    icon: 'map',
    featureId: 'ctx.sidebar.databaseMap',
    targets: ['collection']
  },
  {
    id: 'mongodb.collection.calculateSize',
    label: 'Calculate Size',
    icon: 'size',
    featureId: 'ctx.sidebar.stats',
    targets: ['collection']
  },
  {
    id: 'pins.pin',
    label: 'Pin',
    icon: 'pin',
    featureId: 'ctx.sidebar.pin',
    targets: ['collection', 'postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  {
    id: 'pins.unpin',
    label: 'Unpin',
    icon: 'unpin',
    featureId: 'ctx.sidebar.pin',
    targets: [
      'collection',
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin',
      'redisPin'
    ]
  },
  {
    id: 'mongodb.collection.import',
    label: 'Import into Collection',
    icon: 'import',
    featureId: 'ctx.sidebar.import',
    targets: ['collection']
  },
  {
    id: 'mongodb.collection.export',
    label: 'Export Collection',
    icon: 'export',
    featureId: 'ctx.sidebar.export',
    targets: ['collection']
  },
  {
    id: 'mongodb.collection.generateData',
    label: 'Generate Data',
    icon: 'generate',
    featureId: 'ctx.sidebar.generateData',
    targets: ['collection']
  },
  {
    id: 'mongodb.index.create',
    label: 'Create Index',
    icon: 'index',
    featureId: 'ctx.sidebar.createIndex',
    targets: ['collection', 'indexes']
  },
  {
    id: 'mongodb.validation.open',
    label: 'Validation Rules',
    icon: 'validation',
    featureId: 'ctx.sidebar.validation',
    targets: ['collection', 'validation']
  },
  {
    id: 'mongodb.validation.remove',
    label: 'Remove Validation',
    icon: 'validation',
    featureId: 'ctx.sidebar.validation',
    targets: ['validation'],
    danger: true
  },
  { id: 'mongodb.collection.rename', label: 'Rename', icon: 'rename', targets: ['collection'] },
  {
    id: 'mongodb.collection.clear',
    label: 'Clear All Documents',
    icon: 'clear',
    targets: ['collection'],
    danger: true
  },
  {
    id: 'mongodb.collection.drop',
    label: 'Drop Collection',
    icon: 'drop',
    targets: ['collection'],
    danger: true
  },
  { id: 'mongodb.index.rebuild', label: 'Rebuild Index', icon: 'index', targets: ['index'] },
  // A saved query or note in the Favorites section.
  { id: 'favorite.open', label: 'Open', icon: 'open', targets: ['favorite'] },
  {
    id: 'favorite.assignConnection',
    label: 'Assign Connection…',
    icon: 'connect',
    targets: ['favorite']
  },
  { id: 'favorite.copyQuery', label: 'Copy Query', icon: 'copy', targets: ['favorite'] },
  { id: 'favorite.edit', label: 'Edit…', icon: 'rename', targets: ['favorite'] },
  { id: 'favorite.delete', label: 'Delete', icon: 'delete', targets: ['favorite'], danger: true },
  {
    id: 'mongodb.index.drop',
    label: 'Drop Index',
    icon: 'drop',
    targets: ['index'],
    danger: true
  },
  // The SQL catalog rows.
  // Opens the relation's SELECT draft, or the one already open.
  {
    id: 'catalog.browse',
    label: 'Browse',
    icon: 'open',
    targets: [
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin'
    ]
  },
  {
    id: 'catalog.openDetails',
    label: 'Open Details',
    icon: 'open',
    targets: [
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin'
    ]
  },
  // A file into a SQL table: MongoDB's import window.
  {
    id: 'sql.table.import',
    label: 'Import into Table',
    icon: 'import',
    featureId: 'ctx.sidebar.import',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  // Generated rows into a SQL table: MongoDB's generate window, under MongoDB's own row's
  // feature switch.
  {
    id: 'sql.table.generate',
    label: 'Generate Data',
    icon: 'generate',
    featureId: 'ctx.sidebar.generateData',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject']
  },
  // A SQL table's or database's export to files: MongoDB's windows.
  {
    id: 'sql.table.export',
    label: 'Export Table',
    icon: 'export',
    featureId: 'ctx.sidebar.export',
    targets: [
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin'
    ]
  },
  // A SQL table's Schema Analysis: MongoDB's Schema window.
  {
    id: 'sql.table.schema',
    label: 'Schema',
    icon: 'schema',
    featureId: 'ctx.sidebar.analyzeSchema',
    targets: [
      'postgresqlObject',
      'postgresqlPin',
      'clickhouseObject',
      'clickhousePin',
      'sqliteObject',
      'sqlitePin'
    ]
  },
  // A SQL object's Rename: MongoDB's rename window.
  {
    id: 'catalog.rename',
    label: 'Rename',
    icon: 'rename',
    targets: [
      'postgresqlObject',
      'postgresqlSchema',
      'clickhouseObject',
      'clickhouseDatabase',
      'sqliteObject'
    ]
  },
  // A SQL object's Drop and Clear All Rows: MongoDB's confirm with
  // the statement shown, and the draft's review. The row names the kind ("Drop Table").
  {
    id: 'catalog.truncate',
    label: 'Clear All Rows',
    icon: 'clear',
    targets: ['postgresqlObject', 'clickhouseObject', 'sqliteObject'],
    danger: true
  },
  {
    id: 'catalog.drop',
    label: 'Drop',
    icon: 'drop',
    targets: [
      'postgresqlObject',
      'postgresqlSchema',
      'clickhouseObject',
      'clickhouseDatabase',
      'sqliteObject'
    ],
    danger: true
  },
  {
    id: 'sql.database.export',
    label: 'Export Database',
    icon: 'export',
    featureId: 'ctx.sidebar.export',
    targets: ['postgresqlDatabase', 'clickhouseDatabase', 'sqliteRoot']
  },
  {
    id: 'catalog.collapse',
    label: 'Collapse',
    icon: 'close',
    targets: ['postgresqlGroup']
  },
  // A hidden row's way to the connection form's tree select, open at it.
  {
    id: 'profile.editFilter',
    label: 'Edit Hidden Objects…',
    icon: 'edit',
    targets: ['hiddenRow']
  },
  // The tree's Hide and Show Again (`@shared/tree/treeChildFilters`). Show Again undoes a Hide, so it
  // has no feature ID: it can never be hidden.
  {
    id: 'catalog.hide',
    label: 'Hide',
    icon: 'exclude',
    featureId: 'ctx.sidebar.hide',
    targets: [
      'database',
      'collection',
      'postgresqlDatabase',
      'postgresqlSchema',
      'postgresqlObject',
      'clickhouseDatabase',
      'clickhouseObject'
    ]
  },
  {
    id: 'catalog.show',
    label: 'Show Again',
    icon: 'reveal',
    targets: [
      'database',
      'collection',
      'postgresqlDatabase',
      'postgresqlSchema',
      'postgresqlObject',
      'clickhouseDatabase',
      'clickhouseObject'
    ]
  },
  { id: 'catalog.retry', label: 'Retry', icon: 'refresh', targets: ['catalogStatus'] },
  { id: 'catalog.loadMore', label: 'Load More', icon: 'refresh', targets: ['catalogStatus'] },
  {
    id: 'pins.revealInTree',
    label: 'Reveal in Connection Tree',
    icon: 'reveal',
    targets: ['postgresqlPin', 'clickhousePin', 'sqlitePin', 'redisPin']
  },
  // A Redis database's key browser, and a pinned key in it.
  // The pin's row is labelled Open.
  {
    id: 'redis.keys.open',
    label: 'Browse Keys',
    icon: 'open',
    targets: ['redisDatabase', 'redisPin']
  },
  // A Redis database's keys to a JSON lines file, as Export Database.
  {
    id: 'redis.keys.export',
    label: 'Export Keys',
    icon: 'export',
    featureId: 'ctx.sidebar.export',
    targets: ['redisDatabase']
  },
  // An Export keys file into a Redis database, as every engine's import.
  {
    id: 'redis.keys.import',
    featureId: 'ctx.sidebar.import',
    label: 'Import Keys',
    icon: 'import',
    targets: ['redisDatabase']
  }
];

export const SIDEBAR_ACTION_REGISTRY = createActionRegistry(SIDEBAR_ACTIONS);
