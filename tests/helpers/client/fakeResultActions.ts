/**
 * Real result actions (`resultViewer.actions.ts`) over fakes: the views and the selection hook draw
 * and run them as they do in the app, and a case reads what ran.
 */
import { signal } from '@kontsedal/olas-core';
import {
  createDocumentSelection,
  type DocumentSelectionState
} from '@renderer/results/documentSelection';
import { createResultActions } from '@renderer/results/resultViewer.actions';
import type { WriteAuthority } from '@renderer/results/resultViewer.source';
import { vi } from 'vitest';

/** A write target that can write: `users` in `conn1`'s `shop`. */
export const WRITABLE: WriteAuthority = {
  ok: true,
  target: {
    connectionId: 'conn1',
    dbName: 'shop',
    configRevision: 1,
    collectionName: 'users',
    connectionName: 'Local',
    writeProtection: undefined
  }
};

export interface FakeResultActionsOptions {
  value?: unknown;
  collectionName?: string | undefined;
  authority?: WriteAuthority;
  offersWrites?: boolean;
  editRefusal?: (path: string) => string | undefined;
  selection?: DocumentSelectionState;
}

export function fakeResultActions(options: FakeResultActionsOptions = {}) {
  const generation = signal('op-1');
  const resultValue = signal<unknown>(options.value ?? []);
  const writeAuthority = signal<WriteAuthority>(options.authority ?? WRITABLE);
  const offersWrites = signal(options.offersWrites ?? true);
  const selection = options.selection ?? createDocumentSelection();
  const copies: Array<{ text: string; success: string }> = [];
  const diffs: Record<string, unknown>[][] = [];
  const handlers = {
    handleValueEdit: vi.fn(),
    handleEditField: vi.fn(),
    handleFilterByValue: vi.fn(),
    handleUnsetField: vi.fn(),
    handleUnsetFieldAll: vi.fn(),
    handleCloneDocument: vi.fn(),
    handleInsertDocument: vi.fn(),
    handleEditDocument: vi.fn(),
    handleDeleteDocument: vi.fn(async () => ({ deleted: true })),
    handleDeleteDocuments: vi.fn(async () => ({ deleted: true }))
  };
  const actions = createResultActions({
    generation,
    resultValue,
    collectionName: signal('collectionName' in options ? options.collectionName : 'users'),
    writeAuthority,
    offersWrites,
    selection,
    editRefusal: options.editRefusal ?? (() => undefined),
    copyText: async (text, success) => {
      copies.push({ text, success });
    },
    openDiff: (documents) => diffs.push(documents),
    handlers
  });
  return {
    actions,
    handlers,
    copies,
    diffs,
    generation,
    resultValue,
    writeAuthority,
    offersWrites,
    selection
  };
}
