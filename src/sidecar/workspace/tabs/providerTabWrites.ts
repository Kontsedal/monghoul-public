/**
 * The provider tab's writes: create, the request save with its
 * revision, and the view save. The routes in `query/providerTabs/providerTabs.ts` check the profile first;
 * these check the tab.
 */

import {
  type DraftSourceLocator,
  PROVIDER_TAB_RESULT_LIMIT,
  type ProviderQueryTab
} from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { broadcastEvent } from '../../platform/eventBus';
import { TabUnavailableError } from '../../providers/providerUnavailable';
import type { WorkspaceRepository } from '../workspaceRepository';
import { forgetProviderResult } from './providerSessionResults';
import {
  decodeProviderTabData,
  defaultTableState,
  type ProviderRequestSave,
  type ProviderViewPatch,
  planRequestSave,
  withViewPatch
} from './providerTabData';
import { appendTab } from './tabLifecycle';

/** No open provider tab has this ID: it is gone, closed, or of another kind. */
export class ProviderTabNotFoundError extends Error {
  constructor(tabId: string) {
    super(`Provider tab ${tabId} not found`);
    this.name = 'ProviderTabNotFoundError';
  }
}

export interface AddProviderTabParams {
  connectionId: string;
  title: string;
  request: SqlRequest;
  originResource?: DraftSourceLocator;
  panelId?: string;
  /** An assistant opened it. Write-once. */
  origin?: 'user' | 'mcp';
  /** The row cap of a run; an assistant's call sets it. Else the default. */
  resultLimit?: number;
  /** The favorite the draft opened from, and its saved view. */
  favoriteId?: string;
  view?: ProviderQueryTab['view'];
  table?: ProviderQueryTab['table'];
  chart?: ProviderQueryTab['chart'];
  /** The main window runs the new draft once (`AddQueryTabParams.autorun`). */
  autorun?: true;
}

/** A new draft at revision 1. Nothing runs. */
export function addProviderTab(
  repository: WorkspaceRepository,
  params: AddProviderTabParams
): Promise<ProviderQueryTab> {
  return appendTab(repository, params, (slot) => ({
    ...slot,
    type: 'provider-query',
    title: params.title,
    connectionId: params.connectionId,
    // The tab's engine is its request's.
    providerId: params.request.providerId,
    request: params.request,
    requestRevision: 1,
    ...(params.originResource ? { originResource: params.originResource } : {}),
    origin: params.origin ?? 'user',
    resultLimit: params.resultLimit ?? PROVIDER_TAB_RESULT_LIMIT,
    view: params.view ?? 'table',
    table: params.table ?? defaultTableState(),
    ...(params.chart ? { chart: params.chart } : {}),
    ...(params.favoriteId ? { favoriteId: params.favoriteId } : {})
  }));
}

/** The request save's input: the tab, the revision it was based on, the request, a move. */
export type ProviderRequestSaveArgs = [
  tabId: string,
  expectedRequestRevision: number,
  request: SqlRequest,
  connectionId?: string
];

/** The save's answer, with the run of the old target for the caller to stop. */
export type ProviderRequestSaveOutcome = ProviderRequestSave & { runToStop?: string };

/**
 * The request save. A saved change tells every window the new request and revision.
 *
 * A change of the connection, the database or the schema clears the
 * stored result and the session's in the same write, records its revision so that a run it stops
 * stores no result (`beforeTargetChange`), and answers the operation still running, for the
 * caller to stop. A move puts the tab on `connectionId`.
 */
export async function saveProviderRequest(
  repository: WorkspaceRepository,
  ...[tabId, expectedRequestRevision, request, connectionId]: ProviderRequestSaveArgs
): Promise<ProviderRequestSaveOutcome> {
  let written = false;
  let targetChanged = false;
  let moved = false;
  let runToStop: string | undefined;
  const answer = await repository.updateProviderTabData(tabId, (raw) => {
    if (!raw) throw new ProviderTabNotFoundError(tabId);
    const stored = decodeProviderTabData(raw, tabId);
    if (stored.unavailable) throw new TabUnavailableError(tabId);
    const plan = planRequestSave(raw, stored, expectedRequestRevision, request, connectionId);
    written = plan.data !== null;
    targetChanged = plan.targetChanged === true;
    moved = plan.moved === true;
    const mark = raw['execution'];
    if (targetChanged && mark !== null && typeof mark === 'object') {
      const operationId = (mark as { operationId?: unknown }).operationId;
      if (typeof operationId === 'string') runToStop = operationId;
    }
    return {
      data: plan.data,
      answer: plan.answer,
      ...(targetChanged ? { clearResult: true } : {})
    };
  });
  if (written && answer.status === 'saved') {
    if (targetChanged) forgetProviderResult(tabId);
    broadcastEvent({
      type: 'workspace:tab-updated',
      payload: {
        tabId,
        changes: {
          request,
          requestRevision: answer.requestRevision,
          ...(moved ? { connectionId } : {})
        }
      }
    });
    // A result of an older revision is a `Previous result` now.
    broadcastEvent({
      type: 'providerResults:stale',
      payload: { tabId, requestRevision: answer.requestRevision }
    });
    // The result is gone: each window reads the tab again (an event cannot carry `undefined`).
    if (targetChanged) broadcastEvent({ type: 'tab:invalidate', payload: { tabId } });
  }
  return runToStop === undefined ? answer : { ...answer, runToStop };
}

/** The view save: no revision, and the last write of a field wins. */
export async function saveProviderView(
  repository: WorkspaceRepository,
  tabId: string,
  patch: ProviderViewPatch
): Promise<void> {
  await repository.updateProviderTabData(tabId, (raw) => {
    if (!raw) throw new ProviderTabNotFoundError(tabId);
    if (decodeProviderTabData(raw, tabId).unavailable) throw new TabUnavailableError(tabId);
    return { data: withViewPatch(raw, patch), answer: undefined };
  });
  broadcastEvent({ type: 'workspace:tab-updated', payload: { tabId, changes: { ...patch } } });
}
