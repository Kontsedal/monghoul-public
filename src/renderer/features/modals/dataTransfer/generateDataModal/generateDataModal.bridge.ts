/**
 * Unwraps `generateDataController`'s signals into the plain-value controller the view expects, and
 * feeds it the one input it cannot fetch itself. No cache read is left here — the controller
 * subscribes `connectionTree.getDbSchemas` and `profilesQuery` itself.
 */
import { type CtrlApi, signal } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import type { SqlGeneratePart } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.sql';
import type {
  GenerateDataController,
  SqlGenerateRowInfo,
  SqlGenerateView
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof generateDataController>;

/** Stand-ins for MongoDB's window: the SQL hooks still run, so no hook is conditional. */
const NO_TEXT = signal<string | null>(null);
const NO_FLAG = signal(false);
const NO_ROWS = signal<Record<string, SqlGenerateRowInfo>>({});

/** The SQL part's signals as the view's plain values; null for a MongoDB collection. */
function useSqlView(part: SqlGeneratePart | null, api: Api): SqlGenerateView | null {
  const loading = useValue(part?.loading ?? NO_FLAG);
  const loadError = useValue(part?.loadError ?? NO_TEXT);
  const rows = useValue(part?.rows ?? NO_ROWS);
  const starting = useValue(part?.starting ?? NO_FLAG);
  const problem = useValue(api.sqlProblem);
  const notes = useValue(api.sqlNotes);
  return useMemo(
    () =>
      part
        ? {
            engine: part.engine,
            loading: loading || starting,
            loadError,
            rows,
            problem,
            notes,
            setSource: part.setSource
          }
        : null,
    [part, loading, starting, loadError, rows, problem, notes]
  );
}

export function useGenerateDataBridge(api: Api): GenerateDataController {
  const connectionName = useValue(api.connectionName);
  const fields = useValue(api.fields);
  const expandedNodes = useValue(api.expandedNodes);
  const enabledCount = useValue(api.enabledCount);
  const previewDocs = useValue(api.previewDocs);
  const previewLoading = useValue(api.previewLoading);
  const previewError = useValue(api.previewError);
  const isGenerating = useValue(api.isGenerating);
  const inputsLocked = useValue(api.inputsLocked);
  const generateProgress = useValue(api.generateProgress);

  const documentCount = useField(api.documentCount);
  const sql = useSqlView(api.sqlPart, api);

  return useMemo(
    () => ({
      connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,

      documentCount: documentCount.value,
      setDocumentCount: (value) => api.documentCount.set(value),

      fields,
      expandedNodes,
      enabledCount,
      addField: api.addField,
      updateField: api.updateField,
      deleteField: api.deleteField,
      toggleExpanded: api.toggleExpanded,

      previewDocs,
      previewLoading,
      previewError,
      handleCopyPreview: api.handleCopyPreview,

      isGenerating,
      inputsLocked,
      generateProgress,
      handleGenerate: api.handleGenerate,
      cancel: api.cancel,

      modalId: api.modalId,
      closeModal: api.closeModal,

      sql
    }),
    [
      api,
      connectionName,
      documentCount.value,
      fields,
      expandedNodes,
      enabledCount,
      previewDocs,
      previewLoading,
      previewError,
      isGenerating,
      inputsLocked,
      generateProgress,
      sql
    ]
  );
}
