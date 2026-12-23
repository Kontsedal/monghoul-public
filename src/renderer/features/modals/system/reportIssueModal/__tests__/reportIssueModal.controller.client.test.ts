/**
 * The report-issue modal controller. With `diagnostics` and `clipboard` on `ctx.deps` it is a
 * plain function over two fake objects.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { reportIssueModalController } from '@renderer/features/modals/system/reportIssueModal/reportIssueModal.controller';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function makeDeps(overrides?: {
  collect?: (opts?: { description?: string }) => Promise<unknown>;
  download?: (bundle: unknown, prefix?: string) => Promise<'saved' | 'cancelled'>;
  writeText?: (text: string) => Promise<void>;
}) {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const bundle = { app: 'Monghoul', version: '1.8.1' };
  const diagnostics = {
    collect: vi.fn(async (opts?: { description?: string }) =>
      overrides?.collect ? await overrides.collect(opts) : bundle
    ),
    download: vi.fn(async (b: unknown, prefix?: string) =>
      overrides?.download ? await overrides.download(b, prefix) : ('saved' as const)
    ),
    openReportEmail: vi.fn((_description?: string) => {})
  };
  const clipboard = {
    writeText: vi.fn(async (text: string) => {
      if (overrides?.writeText) await overrides.writeText(text);
    })
  };
  const deps = {
    trpc: {} as never,
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn() },
    diagnostics,
    clipboard,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, toast, diagnostics, clipboard, bundle };
}

const make = (deps: Record<string, unknown>) =>
  createTestController(reportIssueModalController, { deps: deps as never, props: undefined });

describe('reportIssueModalController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts idle with an empty description', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.description.value).toBe('');
    expect(c.api.exporting.value).toBe(false);
    expect(c.api.exported.value).toBe(false);
    expect(c.api.emailCopied.value).toBe(false);
    c.dispose();
  });

  it('collects with a trimmed description, downloads, and toasts', async () => {
    const { deps, toast, diagnostics, bundle } = makeDeps();
    const c = make(deps);
    c.api.description.set('  query hangs on $lookup  ');

    await c.api.downloadDiagnostics();

    expect(diagnostics.collect).toHaveBeenCalledWith({ description: 'query hangs on $lookup' });
    expect(diagnostics.download).toHaveBeenCalledWith(bundle, 'monghoul-report');
    expect(toast.success).toHaveBeenCalledWith('Diagnostics downloaded');
    expect(c.api.exported.value).toBe(true);
    expect(c.api.exporting.value).toBe(false);
    c.dispose();
  });

  it('omits the description entirely when blank', async () => {
    const { deps, diagnostics } = makeDeps();
    const c = make(deps);
    c.api.description.set('    ');

    await c.api.downloadDiagnostics();

    expect(diagnostics.collect).toHaveBeenCalledWith({ description: undefined });
    c.dispose();
  });

  it('resets the exported flag after 4s', async () => {
    const { deps } = makeDeps();
    const c = make(deps);

    await c.api.downloadDiagnostics();
    expect(c.api.exported.value).toBe(true);

    vi.advanceTimersByTime(3999);
    expect(c.api.exported.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(c.api.exported.value).toBe(false);
    c.dispose();
  });

  it('reports a failed collection and stays un-exported', async () => {
    const { deps, toast, diagnostics } = makeDeps({
      collect: async () => {
        throw new Error('sidecar down');
      }
    });
    const c = make(deps);

    await c.api.downloadDiagnostics();

    expect(toast.error).toHaveBeenCalledWith('Failed to export diagnostics', {
      detail: 'sidecar down'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(diagnostics.download).not.toHaveBeenCalled();
    expect(c.api.exported.value).toBe(false);
    expect(c.api.exporting.value).toBe(false);
    c.dispose();
  });

  it('reports a failed download instead of claiming the file was written', async () => {
    const { deps, toast } = makeDeps({
      download: async () => {
        throw new Error('write failed');
      }
    });
    const c = make(deps);

    await c.api.downloadDiagnostics();

    expect(toast.error).toHaveBeenCalledWith('Failed to export diagnostics', {
      detail: 'write failed'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(c.api.exported.value).toBe(false);
    expect(c.api.exporting.value).toBe(false);
    c.dispose();
  });

  it('claims nothing when the user cancels the save dialog', async () => {
    // A cancel is not a failure and not a save: no toast either way, and the button
    // stays in its untouched state rather than flipping to "Downloaded".
    const { deps, toast } = makeDeps({ download: async () => 'cancelled' });
    const c = make(deps);

    await c.api.downloadDiagnostics();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.exported.value).toBe(false);
    expect(c.api.exporting.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    c.dispose();
  });

  it('copies the support address and resets the flag after 3s', async () => {
    const { deps, toast, clipboard } = makeDeps();
    const c = make(deps);

    await c.api.copyEmail();

    expect(clipboard.writeText).toHaveBeenCalledWith('kontsedalbohdan@gmail.com');
    expect(toast.success).toHaveBeenCalledWith('Email copied');
    expect(c.api.emailCopied.value).toBe(true);

    vi.advanceTimersByTime(3000);
    expect(c.api.emailCopied.value).toBe(false);
    c.dispose();
  });

  it('reports a rejected clipboard write, and names the address in the message', async () => {
    const { deps, toast } = makeDeps({
      writeText: async () => {
        throw new Error('denied');
      }
    });
    const c = make(deps);

    await c.api.copyEmail();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to copy the email address. It is kontsedalbohdan@gmail.com.'
    );
    expect(c.api.emailCopied.value).toBe(false);
    c.dispose();
  });

  it('opens the report email with the trimmed description, or none', () => {
    const { deps, diagnostics } = makeDeps();
    const c = make(deps);

    c.api.openEmail();
    expect(diagnostics.openReportEmail).toHaveBeenLastCalledWith(undefined);

    c.api.description.set('  crash on export  ');
    c.api.openEmail();
    expect(diagnostics.openReportEmail).toHaveBeenLastCalledWith('crash on export');
    c.dispose();
  });

  it('clears pending timers on dispose so no signal is written afterwards', async () => {
    const { deps } = makeDeps();
    const c = make(deps);

    await c.api.downloadDiagnostics();
    await c.api.copyEmail();
    expect(c.api.exported.value).toBe(true);
    expect(c.api.emailCopied.value).toBe(true);

    c.dispose();
    // Both resets were pending; disposal must have cancelled them.
    expect(vi.getTimerCount()).toBe(0);
  });
});
