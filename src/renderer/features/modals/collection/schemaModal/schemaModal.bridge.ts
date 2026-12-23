/**
 * Unwraps `schemaModalController`'s signals into the plain-value controller the view expects.
 *
 * The controller owns every read (the tree's stored schema, the curation, the indexes, the
 * Settings sample size), so nothing is pushed in from here.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { schemaModalController } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import type {
  FieldFilter,
  SchemaModalController,
  SchemaTab
} from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import type { SchemaRules } from '@shared/types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof schemaModalController>;

export function useSchemaModalBridge(api: Api): SchemaModalController {
  const connectionName = useValue(api.connectionName);
  const sampleSize = useValue(api.sampleSize);
  const schema = useValue(api.schema);
  const curation = useValue(api.curation);
  const summary = useValue(api.summary);
  const freshness = useValue(api.freshness);
  const indexesByPath = useValue(api.indexesByPath);
  const isAnalyzing = useValue(api.isAnalyzing);
  const analysisProgress = useValue(api.analysisProgress);
  const isCancelPending = useValue(api.isCancelPending);
  const tab = useValue(api.tab);
  const filter = useValue(api.filter);
  const isSavingCuration = useValue(api.isSavingCuration);
  const rulesDraft = useValue(api.rulesDraft);
  const rulesPreview = useValue(api.rulesPreview);

  const searchTerm = useField(api.searchTerm);

  return useMemo(
    () => ({
      sqlEngine: api.sqlEngine,
      connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,

      sampleSize,
      setSampleSize: (value: number) => api.setSampleSize(value),

      schema: schema ?? null,
      curation,
      summary,
      freshness,
      indexesByPath,

      isAnalyzing,
      analysisProgress,
      isCancelPending,
      handleAnalyze: () => void api.handleAnalyze(),
      handleCancel: () => void api.handleCancel(),

      tab,
      setTab: (value: SchemaTab) => api.tab.set(value),
      searchTerm: searchTerm.value,
      setSearchTerm: (value: string) => api.searchTerm.set(value),
      filter,
      setFilter: (value: FieldFilter) => api.filter.set(value),

      editCuration: (edit) => void api.editCuration(edit),
      isSavingCuration,
      rulesDraft,
      setRulesDraft: (update: (previous: SchemaRules) => SchemaRules) => api.setRulesDraft(update),
      commitRules: api.commitRules,
      rulesPreview,

      handleCopySchema: () => void api.handleCopySchema(),
      copyPath: (path) => void api.copyPath(path),
      insertPath: api.insertPath,
      canInsert: api.canInsert,

      modalId: api.modalId,
      closeModal: api.closeModal
    }),
    [
      api,
      connectionName,
      sampleSize,
      schema,
      curation,
      summary,
      freshness,
      indexesByPath,
      isAnalyzing,
      analysisProgress,
      isCancelPending,
      tab,
      searchTerm.value,
      filter,
      isSavingCuration,
      rulesDraft,
      rulesPreview
    ]
  );
}
