import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ImportIntoCollectionControllerProps,
  importIntoCollectionController
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import {
  IMPORT_READ_ONLY_TEXT,
  redisImportConfirm
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.redis';
import type {
  RedisImportPreview,
  RedisImportReview
} from '@shared/providers/redis/redisKeysImport';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { describe, expect, it, vi } from 'vitest';

/**
 * The import window on a Redis database: a file pick reads the file's facts; a read-only connection
 * keeps Start off with its words; skip starts with no review; replace asks its review and MongoDB's
 * confirm with the count, then sends the token; a no starts nothing; a write-protected connection
 * asks before a skip too.
 */

const PREVIEW: RedisImportPreview = {
  fileName: 'keys.jsonl',
  bytes: 2048,
  server: 'redis',
  database: 0,
  keys: 120,
  ended: 'complete',
  sample: [{ key: 'session:1', type: 'hash', ttlMs: '60000' }],
  write: 'allowed',
  writeProtected: false
};

const REVIEW: RedisImportReview = {
  token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
  expiresAt: 0,
  mode: 'replace',
  keys: 120,
  existing: 12,
  unknown: 0,
  refusal: null,
  checked: 120,
  counted: 'all',
  reasons: ['import-replace'],
  reasonLabels: ['Import over keys that exist'],
  writeProtected: false,
  connectionName: 'Sessions',
  database: 9
};

function setup(opts: { preview?: Partial<RedisImportPreview>; confirm?: boolean } = {}) {
  const calls: { procedure: string; input: Record<string, unknown> }[] = [];
  const confirm = { ask: vi.fn(async (_options: Record<string, unknown>) => opts.confirm ?? true) };
  const deps = {
    trpc: {
      redisImport: {
        preview: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'preview', input });
            return { ...PREVIEW, ...opts.preview };
          }
        },
        prepare: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'prepare', input });
            return { ...REVIEW, mode: input['mode'] };
          }
        },
        start: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'start', input });
          }
        }
      },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'rd-1', name: 'Sessions' }]),
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: { mutate: async () => {} }
      }
    },
    confirm,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    dialog: {
      openFileGrant: vi.fn(async (_type: string) => ({
        path: 'C:/data/keys.jsonl',
        grant: 'grant:keys'
      })),
      openDirectoryGrant: vi.fn(async () => null)
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    queryClient: {} as never,
    events: {} as never,
    now: () => 0
  } as unknown as Record<string, unknown>;
  const props: ImportIntoCollectionControllerProps = {
    connectionId: 'rd-1',
    dbName: '9',
    collectionName: 'db9',
    modalId: 'm1',
    redis: { database: 9 }
  };
  const c = createTestController(importIntoCollectionController, { deps: deps as never, props });
  return {
    c,
    calls,
    confirm,
    dialog: deps['dialog'] as { openFileGrant: ReturnType<typeof vi.fn> }
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const procedures = (calls: { procedure: string }[]) => calls.map((call) => call.procedure);

describe('the import window on a Redis database', () => {
  it("a pick opens the keys file filter and reads the file's facts; Start is on", async () => {
    const { c, calls, dialog } = setup();
    await c.api.browseFile();
    await settle();
    expect(dialog.openFileGrant).toHaveBeenCalledWith('jsonl');
    expect(calls[0]).toEqual({
      procedure: 'preview',
      input: { connectionId: 'rd-1', database: 9, grant: 'grant:keys' }
    });
    expect(c.api.redis?.preview.value?.keys).toBe(120);
    expect(c.api.canImport.value).toBe(true);
  });

  it('a read-only connection keeps Start off with its words', async () => {
    const { c } = setup({ preview: { write: 'read-only' } });
    await c.api.browseFile();
    await settle();
    expect(c.api.redis?.problem.value).toBe(IMPORT_READ_ONLY_TEXT);
    expect(c.api.canImport.value).toBe(false);
  });

  it('skip starts with no review and no token', async () => {
    const { c, calls, confirm } = setup();
    await c.api.browseFile();
    await settle();
    await c.api.handleImport();
    expect(procedures(calls)).toEqual(['preview', 'start']);
    expect(calls[1]?.input).toMatchObject({ mode: 'skip', grant: 'grant:keys', database: 9 });
    expect('writeReviewToken' in (calls[1]?.input ?? {})).toBe(false);
    expect(confirm.ask).not.toHaveBeenCalled();
  });

  it('replace asks the review and the confirm with the count, then sends the token; a no starts nothing', async () => {
    const { c, calls, confirm } = setup();
    await c.api.browseFile();
    await settle();
    c.api.setWriteStrategy('upsert');
    await c.api.handleImport();
    expect(procedures(calls)).toEqual(['preview', 'prepare', 'start']);
    expect(calls[2]?.input).toMatchObject({ mode: 'replace', writeReviewToken: REVIEW.token });
    expect(confirm.ask.mock.calls[0]?.[0]).toMatchObject({
      title: 'Replace Existing Keys',
      message: '12 keys of the file exist in db9. They will be deleted and written again.',
      confirmLabel: 'Replace Anyway'
    });
    const no = setup({ confirm: false });
    await no.c.api.browseFile();
    await settle();
    no.c.api.setWriteStrategy('upsert');
    await no.c.api.handleImport();
    expect(procedures(no.calls)).toEqual(['preview', 'prepare']);
  });

  it('a write-protected connection asks before a skip too', async () => {
    const { c, calls } = setup({ preview: { writeProtected: true } });
    await c.api.browseFile();
    await settle();
    await c.api.handleImport();
    expect(procedures(calls)).toEqual(['preview', 'prepare', 'start']);
    expect(calls[1]?.input).toMatchObject({ mode: 'skip' });
  });
});

describe('the confirm words', () => {
  it('says "N keys of the file exist in dbM"; no key only after a whole count', () => {
    const words = (review: Partial<RedisImportReview>) =>
      redisImportConfirm({ ...REVIEW, ...review }, 'keys.jsonl').message;
    expect(words({ existing: 1 })).toBe(
      '1 key of the file exists in db9. It will be deleted and written again.'
    );
    expect(words({ existing: 0 })).toBe(
      'No key of the file exists in db9 now. A key that another client writes during the import is replaced too.'
    );
  });

  it('a part count names the keys it read, and never says no key exists', () => {
    const words = (review: Partial<RedisImportReview>) =>
      redisImportConfirm({ ...REVIEW, ...review }, 'keys.jsonl').message;
    const rest =
      ' The count stopped there, so the keys after them were not checked. Each one of them that exists is replaced too.';
    expect(words({ counted: 'part', checked: 1_000_000 })).toBe(
      `12 of the first 1,000,000 keys of the file exist in db9. They will be deleted and written again.${rest}`
    );
    expect(words({ existing: 0, counted: 'part', checked: 1_000_000 })).toBe(
      `None of the first 1,000,000 keys of the file exists in db9.${rest}`
    );
  });

  it('a refused check names the refusal, and does not say no key exists', () => {
    const words = (review: Partial<RedisImportReview>) =>
      redisImportConfirm({ ...REVIEW, ...review }, 'keys.jsonl').message;
    expect(words({ existing: 0, unknown: 3, refusal: 'NOPERM' })).toBe(
      'None of the keys the server checked exists in db9. The server refused to check 3 keys (NOPERM). They may exist, and are replaced if they do.'
    );
    expect(words({ existing: 2, unknown: 1, refusal: 'NOPERM' })).toBe(
      '2 keys of the file exist in db9. They will be deleted and written again. The server refused to check 1 key (NOPERM). It may exist, and is replaced if it does.'
    );
  });

  it('a protected skip says the protected words; the strip names the file and the mode, not a command', () => {
    const skip = redisImportConfirm(
      { ...REVIEW, mode: 'skip', reasons: [], reasonLabels: [], writeProtected: true },
      'keys.jsonl'
    );
    expect(skip).toMatchObject({
      title: 'Write-Protected Connection',
      confirmLabel: 'Import Anyway',
      protection: {
        kind: 'protected',
        operations: ['Import keys'],
        values: [
          { label: 'file', text: 'keys.jsonl' },
          { label: 'mode', text: 'Skip keys that exist' }
        ]
      }
    });
    expect(skip.protection?.statement).toBeUndefined();
  });
});
