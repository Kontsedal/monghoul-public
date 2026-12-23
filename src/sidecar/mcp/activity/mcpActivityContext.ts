/**
 * How a tool handler tells the audit wrapper what it created, out of band. `AsyncLocalStorage`,
 * since two calls can run at once.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RunOwner } from '@shared/providers/queryRun';

export interface MCPActivityContext {
  tabId?: string;
  operationLogId?: string;
  /** The broker already owns this call's audit row, so the wrapper writes none. */
  ownsAuditRow?: boolean;
  /** The scope refused an approved call at run time, recorded apart from a driver error. */
  deniedScope?: boolean;
  /** Set by the wrapper only; an approved run has none, so an MCP stop leaves it. */
  transportGeneration?: number;
}

const storage = new AsyncLocalStorage<MCPActivityContext>();

/**
 * Inside an MCP tool call, for attribution only, never authorization: an assistant's `tab_close`
 * must not record the user's rejection.
 */
export function isMCPToolCall(): boolean {
  return storage.getStore() !== undefined;
}

/** The generation of an unattended MCP call, else `undefined`. */
export function unattendedTransportGeneration(): number | undefined {
  return storage.getStore()?.transportGeneration;
}

/**
 * The call's generation and session when unattended, so an MCP stop ends its work; the user
 * otherwise.
 */
export function toolRunOwner(sessionId: string | null | undefined): RunOwner {
  const generation = unattendedTransportGeneration();
  return generation === undefined
    ? { kind: 'user' }
    : { kind: 'mcp', transportGeneration: generation, sessionId: sessionId ?? null };
}

/** Runs `fn` with `store` as the ambient report slot. The caller keeps the reference. */
export function runWithMCPActivityContext<T>(store: MCPActivityContext, fn: () => T): T {
  return storage.run(store, fn);
}

/** A no-op outside a wrapped call. */
export function setMCPActivityContext(patch: MCPActivityContext): void {
  const store = storage.getStore();
  if (!store) return;
  if (patch.tabId !== undefined) store.tabId = patch.tabId;
  if (patch.operationLogId !== undefined) store.operationLogId = patch.operationLogId;
  if (patch.ownsAuditRow !== undefined) store.ownsAuditRow = patch.ownsAuditRow;
  if (patch.deniedScope !== undefined) store.deniedScope = patch.deniedScope;
}
