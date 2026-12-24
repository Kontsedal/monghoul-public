/**
 * The `tabs.data` column as the repository writes it: the payload of a new tab, the fields an
 * update merges, and the refusal for a query row of a newer version.
 */
import { MONGO_TAB_VERSION } from '@shared/providers/mongodb/mongoTabPayload';
import type {
  ClusterMonitorTab,
  DatabaseMapTab,
  JSONViewerTab,
  MarkdownTab,
  QueryTab,
  Tab,
  UserManagementTab
} from '@shared/types';
import { encodeProviderTabData } from './providerTabData';
import { encodeRedisTabData } from './redisTabData';

/** The fields an update writes into the `data` JSON column; the rest are row columns. */
export const TAB_DATA_FIELDS = [
  'connectionId',
  'dbName',
  'code',
  'codeRevision',
  'readPreference',
  'viewType',
  'pinnedColumns',
  'tableConfig',
  'treeConfig',
  'previewDrawer',
  'content',
  'sourceLabel',
  'language',
  'pollIntervalMs',
  'editorSplitSize',
  'resultFullscreen',
  'editorMode',
  'builderStages',
  'builderCollectionName',
  'pageSize'
];

/** A data or result write to a query tab saved by a newer version of the app. */
export class TabPayloadUnavailableError extends Error {
  constructor(tabId: string) {
    super(`Tab ${tabId} was saved by a newer version of Monghoul; it is not changed`);
    this.name = 'TabPayloadUnavailableError';
  }
}

/** The `data` payload of a new tab. A query tab's carries this build's version. */
export function encodeTabData(tab: Tab): Record<string, unknown> {
  let data: Record<string, unknown> = {};

  if (tab.type === 'query') {
    const queryTab = tab as QueryTab;
    data = {
      version: MONGO_TAB_VERSION,
      connectionId: queryTab.connectionId,
      dbName: queryTab.dbName,
      code: queryTab.code || '',
      readPreference: queryTab.readPreference,
      viewType: queryTab.viewType,
      pinnedColumns: queryTab.pinnedColumns,
      tableConfig: queryTab.tableConfig,
      // Every field `updateTab`'s `dataFields` list carries has to be here too, or a tab
      // CREATED with it silently loses it and only keeps it from the next update onwards.
      treeConfig: queryTab.treeConfig,
      previewDrawer: queryTab.previewDrawer,
      editorSplitSize: queryTab.editorSplitSize,
      resultFullscreen: queryTab.resultFullscreen,
      editorMode: queryTab.editorMode,
      builderStages: queryTab.builderStages,
      builderCollectionName: queryTab.builderCollectionName,
      pageSize: queryTab.pageSize,
      // Deliberately NOT in `updateTab`'s `dataFields` list either — an assistant's requested
      // cap is what the user approved, and an update that could raise it would widen it after
      // the fact. See `QueryTab.mcpResultLimit`.
      mcpResultLimit: queryTab.mcpResultLimit,
      // Deliberately NOT in `updateTab`'s `dataFields` list: origin is assigned once, at
      // creation, and an update that could flip it would make the AI badge meaningless.
      origin: queryTab.origin
    };
  } else if (tab.type === 'provider-query') {
    // Its own row shape; `TAB_DATA_FIELDS` never writes it.
    data = encodeProviderTabData(tab);
  } else if (tab.type === 'redis') {
    // Its own row shape too; `TAB_DATA_FIELDS` never writes it.
    data = encodeRedisTabData(tab);
  } else if (tab.type === 'markdown') {
    const markdownTab = tab as MarkdownTab;
    data = {
      content: markdownTab.content || '',
      sourceLabel: markdownTab.sourceLabel,
      // See the query branch above — write-once, never in `dataFields`.
      origin: markdownTab.origin
    };
  } else if (tab.type === 'json-viewer') {
    const jsonViewerTab = tab as JSONViewerTab;
    data = {
      content: jsonViewerTab.content || '',
      language: jsonViewerTab.language
    };
  } else if (tab.type === 'cluster-monitor') {
    const monitorTab = tab as ClusterMonitorTab;
    data = {
      connectionId: monitorTab.connectionId,
      pollIntervalMs: monitorTab.pollIntervalMs
    };
  } else if (tab.type === 'user-management') {
    const umTab = tab as UserManagementTab;
    data = {
      connectionId: umTab.connectionId
    };
  } else if (tab.type === 'database-map') {
    const mapTab = tab as DatabaseMapTab;
    data = {
      connectionId: mapTab.connectionId,
      dbName: mapTab.dbName,
      selectedCollection: mapTab.selectedCollection,
      // Write-once, like the query branch's origin.
      origin: mapTab.origin
    };
  }
  return data;
}
