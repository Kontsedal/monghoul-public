/**
 * The diagnostics bundle: what a user sends us after a crash.
 *
 * Two properties make it worth testing rather than eyeballing:
 *
 * 1. **Every read degrades on its own.** The six tRPC calls are each in their own `try`, so a
 *    sidecar that cannot answer one of them still produces a bundle with the other five. A single
 *    shared `try` would turn one unavailable read into an empty report, which is exactly the report
 *    you get from someone whose app is broken enough to file a crash.
 * 2. **`downloadDiagnostics` distinguishes a written file from a dismissed dialog**, so a caller
 *    does not report success for a save the user cancelled (see the note above the return type).
 *    The Tauri and browser paths are also NOT interchangeable: a rejected `writeFile` must
 *    surface, not silently retry as a blob download that cannot work inside the webview.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const answers = {
  version: 'promise' as 'promise' | 'reject',
  responses: {
    getVersion: async () => '1.9.2',
    workspaceGet: async () => ({ tabs: { t1: {}, t2: {} } }),
    providerProfilesList: async () => [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
    getLogs: async () => ({ content: 'log body', totalSize: 4096, readFrom: 0 }),
    operationLogsList: async () => ({
      rows: [
        {
          logId: 'op1',
          category: 'query',
          action: 'execute',
          state: 'success',
          targetSnapshot: {
            kind: 'saved',
            version: 1,
            profileId: 'c1',
            label: 'Local',
            native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
          },
          durationMs: 12,
          requestPreview: 'db.orders.find()',
          startedAt: new Date(1700000000000).toISOString()
        },
        {
          logId: 'op2',
          category: 'administration',
          action: 'drop',
          state: 'error',
          targetSnapshot: { kind: 'app', version: 1 },
          durationMs: null,
          error: { code: 'OPERATION_FAILED', message: 'not authorized' },
          startedAt: new Date(1700000000000).toISOString()
        }
      ],
      nextCursor: null,
      boundary: 'b-1'
    }),
    getLogPath: async () => ({ logPath: '/logs/app.log', logsDir: '/logs' })
  }
};
const writeFile = vi.fn(async (_input: { grant: string; content: string }) => {});
const getLogsInput: unknown[] = [];
const operationLogsInput: unknown[] = [];

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    system: {
      getVersion: { query: () => answers.responses.getVersion() },
      getLogs: {
        query: (input: unknown) => {
          getLogsInput.push(input);
          return answers.responses.getLogs();
        }
      },
      getLogPath: { query: () => answers.responses.getLogPath() },
      writeFile: { mutate: (input: { grant: string; content: string }) => writeFile(input) }
    },
    workspace: { get: { query: () => answers.responses.workspaceGet() } },
    providerProfiles: { list: { query: () => answers.responses.providerProfilesList() } },
    operationLogs: {
      listActivities: {
        query: (input: unknown) => {
          operationLogsInput.push(input);
          return answers.responses.operationLogsList();
        }
      }
    }
  }
}));

/**
 * The host's save dialog, which answers the picked path with its grant. `undefined` is "no Tauri
 * host": the module then downloads a blob.
 */
type Picked = { path: string; grant: string } | null;
let saveImpl: ((fileType: string, defaultName: string) => Promise<Picked>) | undefined;
const saveOptions: { fileType: string; defaultName: string }[] = [];
vi.mock('@renderer/platform/services/dialogService', () => ({
  hasDialogHost: () => saveImpl !== undefined,
  dialogService: {
    saveFileGrant: (fileType: string, defaultName: string) => {
      saveOptions.push({ fileType, defaultName });
      return saveImpl!(fileType, defaultName);
    }
  }
}));

import {
  collectDiagnostics,
  downloadDiagnostics,
  openReportEmail
} from '@renderer/platform/diagnostics';

const RESPONSES = { ...answers.responses };

beforeEach(() => {
  answers.responses = { ...RESPONSES };
  writeFile.mockClear();
  getLogsInput.length = 0;
  operationLogsInput.length = 0;
  saveOptions.length = 0;
  saveImpl = async () => ({ path: '/tmp/report.json', grant: 'g-write' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('collectDiagnostics — a healthy sidecar', () => {
  it('gathers everything a report needs', async () => {
    const bundle = await collectDiagnostics();

    expect(bundle).toMatchObject({
      app: 'Monghoul',
      version: '1.9.2',
      tabCount: 2,
      connectionCount: 3,
      logPath: '/logs/app.log',
      serverLogs: { content: 'log body', totalSize: 4096, readFrom: 0 }
    });
    expect(bundle.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(bundle.platform).toBe(navigator.platform);
    expect(bundle.userAgent).toBe(navigator.userAgent);
  });

  it('asks for the last 256 KB of log and the last 50 operations', async () => {
    // Bounded on purpose: the bundle is emailed, and a 9 MB log is not.
    await collectDiagnostics();
    expect(getLogsInput).toEqual([{ maxBytes: 262144 }]);
    // One page of the activity list, child operations as their own rows.
    expect(operationLogsInput).toEqual([{ filter: { mode: 'all' }, pageSize: 50 }]);
  });

  it('normalises each operation log to the fields a reader needs', async () => {
    const bundle = await collectDiagnostics();
    expect(bundle.recentOperations).toEqual([
      {
        id: 'op1',
        category: 'query',
        action: 'execute',
        state: 'success',
        label: 'Local',
        database: 'shop',
        collection: 'orders',
        durationMs: 12,
        error: null,
        requestPreview: 'db.orders.find()',
        startedAt: new Date(1700000000000).toISOString()
      },
      {
        id: 'op2',
        category: 'administration',
        action: 'drop',
        state: 'error',
        label: null,
        database: null,
        collection: null,
        durationMs: null,
        error: 'not authorized',
        requestPreview: null,
        startedAt: new Date(1700000000000).toISOString()
      }
    ]);
  });

  it('carries the error and component stack when a crash supplied them', async () => {
    const error = new TypeError('cannot read properties of undefined');
    const bundle = await collectDiagnostics({
      error,
      componentStack: '\n at ResultViewer\n at QueryTab',
      description: 'clicked a cell'
    });

    expect(bundle.error).toEqual({
      name: 'TypeError',
      message: 'cannot read properties of undefined',
      stack: error.stack
    });
    expect(bundle.componentStack).toContain('ResultViewer');
    expect(bundle.description).toBe('clicked a cell');
  });

  it('omits the error keys entirely when there was no crash', async () => {
    const bundle = await collectDiagnostics({ error: null, componentStack: null });
    expect('error' in bundle).toBe(false);
    expect('componentStack' in bundle).toBe(false);
    expect('description' in bundle).toBe(false);
  });
});

describe('collectDiagnostics — a sidecar that cannot answer', () => {
  const fail = (message: string) => async () => {
    throw new Error(message);
  };

  it('reports the version as unknown rather than losing the bundle', async () => {
    answers.responses.getVersion = fail('no sidecar') as never;
    const bundle = await collectDiagnostics();
    expect(bundle.version).toBe('unknown');
    expect(bundle.tabCount).toBe(2); // the rest still came through
  });

  it('says so in place of the server logs', async () => {
    answers.responses.getLogs = fail('EACCES') as never;
    const bundle = await collectDiagnostics();
    expect(bundle.serverLogs).toEqual({ error: 'Failed to fetch server logs' });
  });

  it('says so in place of the operation logs', async () => {
    answers.responses.operationLogsList = fail('table locked') as never;
    const bundle = await collectDiagnostics();
    expect(bundle.recentOperations).toEqual({ error: 'Failed to fetch operation logs' });
  });

  it('drops the optional counts silently and keeps the rest', async () => {
    answers.responses.workspaceGet = fail('x') as never;
    answers.responses.providerProfilesList = fail('x') as never;
    answers.responses.getLogPath = fail('x') as never;

    const bundle = await collectDiagnostics();

    expect(bundle.tabCount).toBeUndefined();
    expect(bundle.connectionCount).toBeUndefined();
    expect(bundle.logPath).toBeUndefined();
    expect(bundle.version).toBe('1.9.2');
    expect(bundle.serverLogs).toMatchObject({ content: 'log body' });
  });

  it('still produces a bundle when EVERY read fails', async () => {
    // The worst case is also the likeliest one to be reported, so it must not throw.
    for (const key of Object.keys(answers.responses) as Array<keyof typeof answers.responses>) {
      answers.responses[key] = fail('everything is down') as never;
    }
    const bundle = await collectDiagnostics({ error: new Error('boom') });

    expect(bundle.version).toBe('unknown');
    expect(bundle.serverLogs).toEqual({ error: 'Failed to fetch server logs' });
    expect(bundle.recentOperations).toEqual({ error: 'Failed to fetch operation logs' });
    expect(bundle.error?.message).toBe('boom');
  });

  it('counts zero tabs when the workspace has none', async () => {
    answers.responses.workspaceGet = (async () => ({})) as never;
    expect((await collectDiagnostics()).tabCount).toBe(0);
  });
});

describe('downloadDiagnostics', () => {
  const bundle = { app: 'Monghoul', version: '1.9.2' } as never;

  it('writes the file the dialog chose, and reports it saved', async () => {
    const outcome = await downloadDiagnostics(bundle, 'monghoul-crash');

    expect(outcome).toBe('saved');
    expect(writeFile).toHaveBeenCalledTimes(1);
    const call = writeFile.mock.calls[0]![0];
    expect(call.grant).toBe('g-write');
    expect(JSON.parse(call.content)).toEqual({ app: 'Monghoul', version: '1.9.2' });
  });

  it('offers a timestamped default name under the caller prefix', async () => {
    await downloadDiagnostics(bundle, 'monghoul-crash');
    // The JSON type appends `.json`.
    expect(saveOptions[0]?.fileType).toBe('json');
    expect(saveOptions[0]?.defaultName).toMatch(
      /^monghoul-crash-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/
    );
  });

  it('defaults the prefix when the caller gives none', async () => {
    await downloadDiagnostics(bundle);
    expect(saveOptions[0]?.defaultName).toMatch(/^monghoul-diagnostics-/);
  });

  it('reports CANCELLED, and writes nothing, when the dialog is dismissed', async () => {
    // The distinction the return type exists for: a caller that flips its button to "Exported"
    // here is lying about a file that was never written.
    saveImpl = async () => null;

    expect(await downloadDiagnostics(bundle)).toBe('cancelled');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('lets a failed write surface instead of retrying as a browser download', async () => {
    // A blob download cannot work inside the webview, so swallowing this would hide the real
    // error behind a save that appears to have happened.
    writeFile.mockRejectedValueOnce(new Error('EROFS: read-only file system'));

    await expect(downloadDiagnostics(bundle)).rejects.toThrow('read-only file system');
  });

  it('falls back to a blob download when there is no Tauri host', async () => {
    saveImpl = undefined;
    const created: string[] = [];
    const revoked: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        created.push(blob.type);
        return 'blob:fake';
      },
      revokeObjectURL: (url: string) => revoked.push(url)
    });
    const click = vi.fn();
    const anchor = { href: '', download: '', click } as unknown as HTMLAnchorElement;
    vi.spyOn(document, 'createElement').mockReturnValue(anchor);

    expect(await downloadDiagnostics(bundle)).toBe('saved');

    expect(created).toEqual(['application/json']);
    expect(anchor.download).toMatch(/^monghoul-diagnostics-.*\.json$/);
    expect(click).toHaveBeenCalledTimes(1);
    // Revoked, so a crash report does not leak the blob for the life of the window.
    expect(revoked).toEqual(['blob:fake']);
    expect(writeFile).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('openReportEmail', () => {
  it('opens a mailto with the subject and the attach reminder', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);

    openReportEmail('Crash: cannot read properties of undefined');

    expect(open).toHaveBeenCalledTimes(1);
    const [url, target] = open.mock.calls[0]!;
    expect(target).toBe('_blank');
    expect(url).toContain('mailto:kontsedalbohdan@gmail.com');
    const decoded = decodeURIComponent(url as string);
    expect(decoded).toContain('subject=Monghoul Issue Report');
    expect(decoded).toContain('Crash: cannot read properties of undefined');
    expect(decoded).toContain('Please attach the downloaded diagnostics JSON file');
    vi.unstubAllGlobals();
  });

  it('prompts the user to describe the issue when there is no description', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);

    openReportEmail();

    expect(decodeURIComponent(open.mock.calls[0]![0] as string)).toContain(
      'Please describe the issue:'
    );
    vi.unstubAllGlobals();
  });
});
