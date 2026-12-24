/**
 * Pushes the Explain view's props into `explainViewController` and gives the view its plan section:
 * the plan table's controller (`planView.bridge.ts`) plus MongoDB's Compare candidates and Create
 * index.
 *
 * `ExplainViewView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` arrays; `explainView.bridge.client.test.tsx` pins the three that move alone:
 * `canProfileCandidates` (a `code` push), `isProfilingCandidates` (an error settle) and
 * `canCreateIndex` (a `connectionName` push). The input pushes are layout effects.
 */
import { useValue } from '@kontsedal/olas-react';
import type { ExplainViewApi } from '@renderer/results/views/explainView/explainView.controller';
import type {
  ExplainViewController,
  ExplainViewProps,
  PlanCandidatesControl
} from '@renderer/results/views/explainView/explainView.types';
import type { PlanIndexProposal } from '@shared/providers/plan/planFindings';
import { useCallback, useLayoutEffect, useMemo } from 'react';
import { usePlanViewBridge } from './planView.bridge';

export function useExplainViewBridge(
  api: ExplainViewApi,
  props: ExplainViewProps
): ExplainViewController {
  const {
    data,
    connectionId,
    connectionName,
    dbName,
    collectionName,
    tabId,
    code,
    planSource,
    planHistory
  } = props;

  // Input pushes are layout effects, because they feed render-time computeds.
  useLayoutEffect(() => {
    api.setData(data);
  }, [api, data]);
  useLayoutEffect(() => {
    api.setConnectionId(connectionId);
  }, [api, connectionId]);
  useLayoutEffect(() => {
    api.setConnectionName(connectionName);
  }, [api, connectionName]);
  useLayoutEffect(() => {
    api.setDbName(dbName);
  }, [api, dbName]);
  useLayoutEffect(() => {
    api.setCollectionName(collectionName);
  }, [api, collectionName]);
  useLayoutEffect(() => {
    api.setTabId(tabId);
  }, [api, tabId]);
  useLayoutEffect(() => {
    api.setCode(code);
  }, [api, code]);
  useLayoutEffect(() => {
    api.setPlanSource(planSource);
  }, [api, planSource]);
  useLayoutEffect(() => {
    api.setPlanHistory(planHistory ?? null);
  }, [api, planHistory]);

  const onCreateIndex = useCallback(
    (proposal: PlanIndexProposal) => api.onCreateIndex(proposal),
    [api]
  );
  const onProfileCandidates = useCallback(() => {
    void api.onProfileCandidates();
  }, [api]);

  const isMongodb = useValue(api.planModel, {
    select: (model) => model?.summary.engine === 'mongodb'
  });
  const canProfileCandidates = useValue(api.canProfileCandidates);
  const hasProfiledCandidates = useValue(api.hasProfiledCandidates);
  const isProfilingCandidates = useValue(api.isProfiling);
  const canCreateIndex = useValue(api.canCreateIndex);
  const table = usePlanViewBridge(api.planView);

  const candidates = useMemo<PlanCandidatesControl | null>(
    () =>
      isMongodb
        ? {
            canProfile: canProfileCandidates && !hasProfiledCandidates,
            profiled: hasProfiledCandidates,
            profiling: isProfilingCandidates,
            profile: onProfileCandidates
          }
        : null,
    [
      isMongodb,
      canProfileCandidates,
      hasProfiledCandidates,
      isProfilingCandidates,
      onProfileCandidates
    ]
  );

  const plan = useMemo(
    () =>
      table && isMongodb
        ? { ...table, candidates, createIndex: canCreateIndex ? onCreateIndex : null }
        : table,
    [table, isMongodb, candidates, canCreateIndex, onCreateIndex]
  );

  return useMemo<ExplainViewController>(() => ({ plan }), [plan]);
}
