/**
 * Tests for the tree-owned modal controller. The chain under test is
 *
 *     ModalProvider publishes the stack top → a 0-or-1 collection keyed by modal id
 *       → the modal's controller as a direct member → `modal.api`
 *
 * and the claims that make it a faithful replacement for mounting a controller per modal:
 *
 * 1. **Nothing is built while nothing is open.**
 * 2. **The modal's controller is constructed with its `openModal` props PLUS `modalId`**, the id
 *    the modal needs to close itself.
 * 3. **Closing disposes it**, and **covering it with a second modal disposes it too**: the
 *    provider renders only the top, so being covered is being unmounted.
 * 4. **Uncovering mints a FRESH controller**, as a remount does.
 * 5. **An id with no controller resolves to `null`, not a throw.** `ConfirmModal` and the
 *    legacy eager-JSX form both land there. The source FILTERS such an id, so it produces no
 *    member at all rather than a member exposing `null`.
 *
 * The registry is mocked so the cases turn on the mechanism rather than on any real modal's
 * dependency surface (a real one would drag Monaco and a dozen query mocks in).
 */
import { type Ctx, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({
  constructed: [] as Array<Record<string, unknown>>,
  disposed: 0
}));

/** A stand-in for a modal controller: records the props it was constructed with. */
const fakeModalController = vi.hoisted(
  () =>
    // The loose `ctx` type mirrors the registry's own loose props — the map is heterogeneous.
    ((ctx: any, props: Record<string, unknown>) => {
      log.constructed.push(props);
      ctx.onDispose(() => {
        log.disposed++;
      });
      return { draft: props };
    }) as never
);

vi.mock('@renderer/workspace/modals/controllerRegistry', async () => {
  const { defineController: def } = await import('@kontsedal/olas-core');
  const controller = def(fakeModalController as never);
  return {
    // Synchronous. `undefined` is the answer for an id with no controller, which the source
    // filters out.
    modalController: (id: string) => (id === 'no-controller' ? undefined : controller)
  };
});

import { modalChild } from '@renderer/workspace/modals/modalChild';
import { __resetModalStackForTest, publishTopModal } from '@renderer/workspace/modals/modalStack';

const hostController = defineController((ctx: Ctx) => ({ modal: modalChild(ctx) }));

/**
 * Every root built by a case, so `afterEach` can dispose them.
 *
 * **This file MUST dispose them.** The published stack top is a MODULE-level signal, so it
 * reaches every live root in the process. An undisposed root from an earlier case would
 * construct a modal controller of its own on the next `publishTopModal`, and the construction
 * counts would climb with the file (2, 3, 4, 6 ...).
 *
 * In the app there is nothing to guard against: a detached window is a separate webview with its
 * own module instances, so its stack signal and its `ModalProvider` are its own.
 */
const built: Array<{ dispose: () => void }> = [];

function build() {
  log.constructed = [];
  log.disposed = 0;
  const host = createTestController(hostController, {
    deps: {} as never,
    props: undefined as never
  });
  built.push(host);
  return host;
}

/**
 * Two macrotasks for the async work a root starts. The collection itself builds its member in the
 * same turn as the publish.
 */
const settle = async () => {
  await new Promise<void>((r) => setTimeout(r, 0));
  await new Promise<void>((r) => setTimeout(r, 0));
};

beforeEach(() => __resetModalStackForTest());
afterEach(() => {
  while (built.length > 0) built.pop()?.dispose();
  __resetModalStackForTest();
});

describe('modalChild', () => {
  it('builds nothing while no modal is open', async () => {
    const host = build();
    await settle();

    expect(host.api.modal.members.items.value).toHaveLength(0);
    expect(host.api.modal.api.value).toBeNull();
    expect(log.constructed).toEqual([]);
  });

  it("constructs the modal's controller with its props plus modalId", async () => {
    const host = build();

    publishTopModal({
      id: 'rename-database',
      props: { connectionId: 'c1', currentDbName: 'orders' }
    });
    await settle();

    // `modalId` is supplied by the host from the stack entry.
    expect(log.constructed).toEqual([
      { connectionId: 'c1', currentDbName: 'orders', modalId: 'rename-database' }
    ]);
    expect(host.api.modal.api.value).not.toBeNull();
  });

  it('disposes it when the modal closes', async () => {
    const host = build();
    publishTopModal({ id: 'logs', props: {} });
    await settle();
    expect(host.api.modal.api.value).not.toBeNull();

    publishTopModal(null);
    await settle();

    expect(host.api.modal.api.value).toBeNull();
    expect(log.disposed).toBe(1);
  });

  it('disposes it when a second modal covers it, and mints a fresh one when uncovered', async () => {
    const host = build();
    publishTopModal({ id: 'logs', props: {} });
    await settle();
    const first = host.api.modal.api.value;

    // `ModalProvider` renders only the top, so being covered IS being unmounted.
    publishTopModal({ id: 'hotkeys', props: {} });
    await settle();
    expect(log.disposed).toBe(1);
    expect(host.api.modal.api.value).not.toBe(first);

    publishTopModal({ id: 'logs', props: {} });
    await settle();

    expect(host.api.modal.api.value).not.toBeNull();
    expect(host.api.modal.api.value).not.toBe(first);
    expect(log.constructed).toHaveLength(3);
  });

  it('answers null for an id with no controller, rather than throwing', async () => {
    const host = build();

    publishTopModal({ id: 'no-controller', props: {} });
    await settle();

    // No member at all: the source drops an id with no controller.
    expect(host.api.modal.members.items.value).toHaveLength(0);
    expect(host.api.modal.api.value).toBeNull();
    expect(log.constructed).toEqual([]);
  });

  it('disposes the open modal with the root', async () => {
    const host = build();
    publishTopModal({ id: 'logs', props: {} });
    await settle();

    host.dispose();

    expect(log.disposed).toBe(1);
  });

  it('is per-root — a second root owns its own modal controller', async () => {
    // Not a caveat in the app (a detached window is a separate webview, so its stack signal
    // and provider are its own) but it IS the property this file has to manage: the stack is
    // a module signal, so two roots in one process both build one.
    build();
    build();

    publishTopModal({ id: 'logs', props: {} });
    await settle();

    expect(log.constructed).toHaveLength(2);
  });

  it('does not churn the controller while the top entry stays put', async () => {
    const host = build();
    const entry = { id: 'logs', props: {} };
    publishTopModal(entry);
    await settle();
    const before = host.api.modal.api.value;

    // The same entry republished — the provider's layout effect only fires on a real change,
    // and the collection's diff makes a same-key source a no-op regardless.
    publishTopModal(entry);
    await settle();

    expect(host.api.modal.api.value).toBe(before);
    expect(log.constructed).toHaveLength(1);
    expect(log.disposed).toBe(0);
  });
});

describe('modalChild — the signal is live for React', () => {
  it('moves api from null to the controller once the collection reconciles', async () => {
    const host = build();
    const seen: unknown[] = [];
    const stop = host.api.modal.api.subscribe((v) => seen.push(v));

    publishTopModal({ id: 'logs', props: {} });
    await settle();
    stop();

    // The mount point renders nothing on the null and the modal on the controller, so every one
    // of them guards. `seen[0]` is the value before the publish. The member exists in the same
    // turn as the publish, so in the app the null comes from the render before
    // `ModalProvider`'s layout effect publishes the modal.
    expect(seen[0]).toBeNull();
    expect(seen[seen.length - 1]).not.toBeNull();
  });
});

/** Kept out of the fake controller's module scope so the mock factory stays hoistable. */
void signal;
