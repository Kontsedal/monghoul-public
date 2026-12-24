import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { errorMessage, failureDetail, toastFailure, trpcMutation } from '@renderer/data/mutations';
import { describe, expect, it, vi } from 'vitest';

function makeDeps(mutate: (input: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown>) {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return {
    deps: {
      trpc: { thing: { doIt: { mutate } } },
      queryClient: {} as never,
      events: {} as never,
      toast,
      modals: { close: vi.fn(), closeAll: vi.fn() },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => 0
    } as unknown as Record<string, unknown>,
    toast
  };
}

/** Builds a controller exposing one `trpcMutation` over `deps.trpc.thing.doIt`. */
const harness = (options?: { onSuccess?: (r: unknown, v: unknown) => void }) =>
  defineController((ctx) => ({
    run: trpcMutation(ctx, (ctx.deps.trpc as never as { thing: { doIt: never } }).thing.doIt, {
      name: 'thing.doIt',
      errorFallback: 'Failed to do it',
      onSuccess: options?.onSuccess
    })
  }));

describe('errorMessage', () => {
  it('prefers the error message, falls back otherwise', () => {
    expect(errorMessage(new Error('server said no'), 'fb')).toBe('server said no');
    expect(errorMessage(new Error(''), 'fb')).toBe('fb');
    expect(errorMessage('a bare string', 'fb')).toBe('fb');
    expect(errorMessage(undefined, 'fb')).toBe('fb');
  });
});

describe('trpcMutation', () => {
  it('forwards variables to the procedure and returns its result', async () => {
    // Params are declared so the mock's call tuple is typed: `vi.fn(async () => …)` infers a
    // zero-arg signature and `calls[0][0]` then fails to typecheck.
    const mutate = vi.fn(async (_input: unknown, _opts?: { signal?: AbortSignal }) => ({
      ok: true
    }));
    const { deps } = makeDeps(mutate);
    const c = createTestController(harness(), { deps: deps as never, props: undefined });

    const result = await c.api.run.run({ id: 7 } as never);
    expect(result).toEqual({ ok: true });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]?.[0]).toEqual({ id: 7 });
    c.dispose();
  });

  it('passes an AbortSignal so a disposed run can be cancelled', async () => {
    const mutate = vi.fn(async (_input: unknown, _opts?: { signal?: AbortSignal }) => undefined);
    const { deps } = makeDeps(mutate);
    const c = createTestController(harness(), { deps: deps as never, props: undefined });

    await c.api.run.run({} as never);
    const opts = mutate.mock.calls[0]?.[1] as { signal?: AbortSignal } | undefined;
    expect(opts?.signal).toBeInstanceOf(AbortSignal);
    c.dispose();
  });

  it('toasts the server message on failure', async () => {
    const { deps, toast } = makeDeps(async () => {
      throw new Error('duplicate key');
    });
    const c = createTestController(harness(), { deps: deps as never, props: undefined });

    await expect(c.api.run.run({} as never)).rejects.toThrow('duplicate key');
    expect(toast.error).toHaveBeenCalledWith('duplicate key');
    c.dispose();
  });

  it('falls back to the supplied message when the rejection has none', async () => {
    const { deps, toast } = makeDeps(async () => {
      throw new Error('');
    });
    const c = createTestController(harness(), { deps: deps as never, props: undefined });

    await expect(c.api.run.run({} as never)).rejects.toThrow();
    expect(toast.error).toHaveBeenCalledWith('Failed to do it');
    c.dispose();
  });

  /** A harness whose mutation names an `errorPrefix`. */
  const prefixed = defineController((ctx) => ({
    run: trpcMutation(ctx, (ctx.deps.trpc as never as { thing: { doIt: never } }).thing.doIt, {
      name: 'thing.doIt',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to do it'
    })
  }));

  it('with a prefix, toasts the prefix and sets the server message under it as detail', async () => {
    // The two are not joined into one line such as "Failed to do it: duplicate key": the toast
    // `detail` carries the server message.
    const { deps, toast } = makeDeps(async () => {
      throw new Error('duplicate key');
    });
    const c = createTestController(prefixed, { deps: deps as never, props: undefined });

    await expect(c.api.run.run({} as never)).rejects.toThrow('duplicate key');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Failed to do it', { detail: 'duplicate key' });
    c.dispose();
  });

  it('trims the server message, and drops one that is blank or says the prefix again', async () => {
    for (const [thrown, detail] of [
      [`  duplicate key ${String.fromCharCode(10)}`, 'duplicate key'],
      ['   ', undefined],
      ['Failed to do it', undefined],
      [' Failed to do it ', undefined]
    ] as const) {
      const { deps, toast } = makeDeps(async () => {
        throw new Error(thrown);
      });
      const c = createTestController(prefixed, { deps: deps as never, props: undefined });

      await expect(c.api.run.run({} as never)).rejects.toThrow();
      if (detail) expect(toast.error, thrown).toHaveBeenCalledWith('Failed to do it', { detail });
      else expect(toast.error.mock.calls[0], thrown).toEqual(['Failed to do it']);
      c.dispose();
    }
  });

  it('with a prefix and no server message, toasts the prefix alone', async () => {
    const { deps, toast } = makeDeps(async () => {
      throw new Error('');
    });
    const c = createTestController(prefixed, { deps: deps as never, props: undefined });

    await expect(c.api.run.run({} as never)).rejects.toThrow();
    expect(toast.error).toHaveBeenCalledWith('Failed to do it');
    c.dispose();
  });

  it('does not toast on success, and forwards onSuccess', async () => {
    const onSuccess = vi.fn();
    const { deps, toast } = makeDeps(async () => 'done');
    const c = createTestController(harness({ onSuccess }), {
      deps: deps as never,
      props: undefined
    });

    await c.api.run.run({ a: 1 } as never);
    expect(toast.error).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith('done', { a: 1 });
    c.dispose();
  });

  it('tracks pending state across the call', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { deps } = makeDeps(async () => {
      await gate;
      return undefined;
    });
    const c = createTestController(harness(), { deps: deps as never, props: undefined });

    expect(c.api.run.isPending.value).toBe(false);
    const inFlight = c.api.run.run({} as never);
    expect(c.api.run.isPending.value).toBe(true);
    release?.();
    await inFlight;
    expect(c.api.run.isPending.value).toBe(false);
    c.dispose();
  });
});

/**
 * The abort rules under olas 1.x. `reset()` and a dispose still abort the run in flight, as
 * `.wiki/pitfalls/olas-reset-aborts.md` describes, and an aborted run is not a failure: it must not
 * raise the error toast. A `detached` run belongs to no screen and must outlive its owner. A real
 * failure toasts once.
 */
describe('trpcMutation — aborts and failures on olas 1.x', () => {
  /** A procedure call that stays open until the test settles it, recording its signal. */
  function heldProcedure() {
    const held: { signal?: AbortSignal; resolve?: (v: unknown) => void } = {};
    const mutate = vi.fn(
      (_input: unknown, opts?: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          held.signal = opts?.signal;
          held.resolve = resolve;
          opts?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );
    return { mutate, held };
  }

  const owner = (options: { detached?: true } = {}) =>
    defineController((ctx) => ({
      run: trpcMutation(ctx, (ctx.deps.trpc as never as { thing: { doIt: never } }).thing.doIt, {
        name: 'thing.doIt',
        errorFallback: 'It failed',
        ...options
      })
    }));

  it('reset() aborts the run in flight without an error toast', async () => {
    const { mutate, held } = heldProcedure();
    const { deps, toast } = makeDeps(mutate);
    const c = createTestController(owner(), { deps: deps as never, props: undefined });

    const running = c.api.run.run({} as never);
    c.api.run.reset();

    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(held.signal?.aborted).toBe(true);
    expect(c.api.run.isPending.value).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a dispose aborts the run in flight without an error toast', async () => {
    const { mutate, held } = heldProcedure();
    const { deps, toast } = makeDeps(mutate);
    const c = createTestController(owner(), { deps: deps as never, props: undefined });

    const running = c.api.run.run({} as never);
    c.dispose();

    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(held.signal?.aborted).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a detached run outlives its owner and finishes', async () => {
    const { mutate, held } = heldProcedure();
    const { deps, toast } = makeDeps(mutate);
    const c = createTestController(owner({ detached: true }), {
      deps: deps as never,
      props: undefined
    });

    const running = c.api.run.run({} as never);
    c.dispose();
    expect(held.signal?.aborted).toBe(false);

    held.resolve?.({ ok: true });
    await expect(running).resolves.toEqual({ ok: true });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a failure toasts exactly once', async () => {
    const { deps, toast } = makeDeps(async () => {
      throw new Error('server said no');
    });
    const c = createTestController(owner(), { deps: deps as never, props: undefined });

    await expect(c.api.run.run({} as never)).rejects.toThrow('server said no');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('server said no');
    c.dispose();
  });
});

describe('toastFailure', () => {
  it('sets the error under the message as its detail', () => {
    const toast = { error: vi.fn() };
    toastFailure(toast, 'Failed to close tab', new Error('  sidecar down '));
    expect(toast.error).toHaveBeenCalledWith('Failed to close tab', { detail: 'sidecar down' });
  });

  it('shows the message alone for an empty error, a plain value or the same words', () => {
    for (const thrown of [
      new Error(''),
      'not an error',
      undefined,
      new Error(' Failed to close tab ')
    ]) {
      const toast = { error: vi.fn() };
      toastFailure(toast, 'Failed to close tab', thrown);
      expect(toast.error.mock.calls).toEqual([['Failed to close tab']]);
    }
  });

  it('failureDetail answers undefined where there is nothing to add', () => {
    expect(failureDetail(new Error('boom'), 'Failed')).toBe('boom');
    expect(failureDetail(new Error('Failed'), 'Failed')).toBeUndefined();
    expect(failureDetail(null, 'Failed')).toBeUndefined();
  });
});
