/**
 * Tests for the construct-once-then-persist child helper.
 *
 * With the helper a view stops OWNING a controller's lifetime and ATTACHES to one the tree owns.
 * Every semantic that makes that safe is pinned here rather than in the six controllers that call
 * it: a shared composable is tested where it is shared, as in `pollLoop.client.test.ts` and
 * `longTask.client.test.ts`.
 *
 * The load-bearing claims:
 *
 * 1. **Lazy.** Nothing is constructed until the accessor is called. This is what keeps a
 *    `createAppRoot()` in a unit test from building the Sidebar (which touches
 *    `deps.trpc` at construction) or arming the health banner's 10s probe.
 * 2. **Once.** Repeated calls return the SAME api: a second view mount, a StrictMode
 *    double-mount and a remount after a hide all attach to one instance.
 * 3. **`peek()` never constructs.** The non-constructing read the always-mounted
 *    `query.refreshCollection` dispatch needs.
 * 4. **`onAttach` runs once, after construction.** It is the seam the Sidebar uses to apply
 *    "constructed while hidden ⇒ start suspended".
 * 5. **The parent still owns it.** Disposing the parent disposes the child, which is the
 *    property that makes "the tree owns lifetime" true rather than a slogan.
 */
import { type Ctx, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { type AttachOnce, attachOnce } from '@renderer/platform/attachOnce';
import { describe, expect, it, vi } from 'vitest';

/** Records every construction and disposal so laziness and once-ness are observable. */
const log = {
  constructed: 0,
  disposed: 0,
  suspended: 0,
  reset() {
    this.constructed = 0;
    this.disposed = 0;
    this.suspended = 0;
  }
};

const childController = defineController((ctx: Ctx) => {
  log.constructed++;
  const value = signal('child');
  ctx.onDispose(() => {
    log.disposed++;
  });
  ctx.onSuspend(() => {
    log.suspended++;
  });
  return { value };
});

/** A host controller exposing the accessor, so the helper is exercised through a real ctx. */
const hostController = (onAttach?: (handle: { suspend: () => void }) => void) =>
  defineController((ctx: Ctx) => {
    const ensureChild: AttachOnce<{ value: ReturnType<typeof signal<string>> }> = attachOnce(
      ctx,
      childController,
      onAttach
    );
    return { ensureChild };
  });

function build(onAttach?: (handle: { suspend: () => void }) => void) {
  log.reset();
  return createTestController(hostController(onAttach), {
    deps: {} as never,
    props: undefined as never
  });
}

describe('attachOnce', () => {
  it('constructs nothing until the accessor is called', () => {
    const host = build();

    // The whole point of lazy: building the parent must not build this.
    expect(log.constructed).toBe(0);

    host.api.ensureChild();

    expect(log.constructed).toBe(1);
  });

  it('returns the same instance on every later call', () => {
    const host = build();

    const first = host.api.ensureChild();
    const second = host.api.ensureChild();
    const third = host.api.ensureChild();

    expect(log.constructed).toBe(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('keeps the instance across a "view unmounted and remounted" cycle', () => {
    const host = build();

    const beforeHide = host.api.ensureChild();
    beforeHide.value.set('edited');

    // A remount calls the accessor again, and the state it wrote must still be there.
    const afterShow = host.api.ensureChild();

    expect(afterShow).toBe(beforeHide);
    expect(afterShow.value.peek()).toBe('edited');
    expect(log.disposed).toBe(0);
  });

  it('peek() answers null before construction and never constructs', () => {
    const host = build();

    expect(host.api.ensureChild.peek()).toBeNull();
    // The claim that matters: asking did not build anything.
    expect(log.constructed).toBe(0);

    const api = host.api.ensureChild();

    expect(host.api.ensureChild.peek()).toBe(api);
  });

  it('handle() exposes the lifecycle handle for a parent-driven suspend', () => {
    const host = build();

    expect(host.api.ensureChild.handle()).toBeNull();

    host.api.ensureChild();
    host.api.ensureChild.handle()?.suspend();

    expect(log.suspended).toBe(1);
  });

  it('runs onAttach exactly once, after the child is constructed', () => {
    const onAttach = vi.fn((handle: { suspend: () => void }) => {
      // The Sidebar's real use: apply "constructed while hidden ⇒ start suspended".
      handle.suspend();
    });
    const host = build(onAttach);

    host.api.ensureChild();
    host.api.ensureChild();
    host.api.ensureChild();

    expect(onAttach).toHaveBeenCalledTimes(1);
    expect(log.suspended).toBe(1);
  });

  it('disposes the child with the parent — the tree owns the lifetime', () => {
    const host = build();
    host.api.ensureChild();

    host.dispose();

    expect(log.disposed).toBe(1);
  });

  it('disposes nothing when the child was never constructed', () => {
    const host = build();

    host.dispose();

    expect(log.constructed).toBe(0);
    expect(log.disposed).toBe(0);
  });
});
