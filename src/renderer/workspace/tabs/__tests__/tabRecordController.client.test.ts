/**
 * The transitional tab-record controller (`tabRecordController.ts`): the once-shown
 * `hasBeenActive` gate and the no-detach behaviour, for the two React-hook leaves
 * (MarkdownViewer and UserManagement) that read `tab.get` through it.
 *
 * The record is fed the real way: `deps.trpc.tab.get.query` is a mock that the olas `tabGetQuery`
 * fetcher calls, so latching the gate enables the subscription, which fetches and lands the tab.
 * There is no `vi.mock`: `createTestController` builds a real root over a plain deps object.
 *
 * Central pin: a tab that was shown and then hidden must not detach. `hasBeenActive` is latched by
 * `setActive(true)` and never un-set. An olas subscription detaches on `enabled: false` (`data`
 * becomes `undefined`), which would blank the panel, so `setActive(false)` must leave the
 * subscription attached and the record intact.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabRecordController } from '@renderer/workspace/tabs/tabRecordController';
import type { Tab } from '@shared/types';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { describe, expect, it, vi } from 'vitest';

const TAB = {
  id: 'tab1',
  type: 'markdown',
  title: 'Doc',
  order: 0,
  active: true,
  content: '# Hi'
} as unknown as Tab;

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(props: { tabId?: string; initialActive?: boolean } = {}) {
  const query = vi.fn(async () => TAB);
  const deps = { trpc: { tab: { get: { query } } } } as unknown as Record<string, unknown>;
  const c = createTestController(tabRecordController, {
    deps: deps as never,
    props: { tabId: props.tabId ?? 'tab1', initialActive: props.initialActive }
  });
  return { c, query };
}

describe('tabRecordController saves', () => {
  /** A note over one shared command port, so a second controller is a remount in one window. */
  function noteWorld() {
    const toast = { error: vi.fn() };
    let fail = true;
    const setContent = vi.fn(async () => {
      if (fail) throw new Error('disk full');
      return undefined;
    });
    const deps: Record<string, unknown> = {
      trpc: { tab: { get: { query: vi.fn(async () => TAB) }, setContent: { mutate: setContent } } },
      toast
    };
    let attached = 0;
    const commands = fakeCommands(() => deps);
    deps['commands'] = {
      ...commands,
      saveLanes: () => {
        attached += 1;
        return commands.saveLanes();
      }
    };
    const mount = () =>
      createTestController(tabRecordController, {
        deps: deps as never,
        props: { tabId: 'tab1', initialActive: true }
      });
    return {
      toast,
      mount,
      attached: () => attached,
      setFail: (next: boolean) => {
        fail = next;
      }
    };
  }

  it('a note that saves nothing attaches no command owner', async () => {
    const world = noteWorld();
    const c = world.mount();
    await flush();
    expect(world.attached()).toBe(0);
    // The first save attaches it, so the count above proves the gate and not a dead counter.
    c.api.saveContent('# Hi there');
    await flush();
    expect(world.attached()).toBeGreaterThan(0);
    c.dispose();
  });

  it('a failed save toasts once per episode, and a remount does not repeat it', async () => {
    const world = noteWorld();
    const c = world.mount();
    c.api.saveContent('# a');
    await flush();
    expect(world.toast.error).toHaveBeenCalledWith('Could not save the note', {
      detail: 'disk full'
    });
    // The second failure, with the same reason: no second toast.
    c.api.saveContent('# ab');
    await flush();
    expect(world.toast.error).toHaveBeenCalledTimes(1);
    c.dispose();

    // The note mounts again while its lane is still failed, and saves again.
    const again = world.mount();
    again.api.saveContent('# abc');
    await flush();
    expect(world.toast.error).toHaveBeenCalledTimes(1);

    // A save that works ends the episode; the next failure toasts.
    world.setFail(false);
    again.api.saveContent('# abcd');
    await flush();
    world.setFail(true);
    again.api.saveContent('# abcde');
    await flush();
    expect(world.toast.error).toHaveBeenCalledTimes(2);
    again.dispose();
  });
});

describe('tabRecordController', () => {
  it('does not fetch until the tab has been shown (enabled gate)', async () => {
    const { c, query } = setup({ initialActive: false });
    await flush();
    expect(query).not.toHaveBeenCalled();
    expect(c.api.tab.value).toBeUndefined();
    c.dispose();
  });

  it('fetches and lands the record once initialActive seeds the gate', async () => {
    const { c, query } = setup({ initialActive: true });
    await flush();
    expect(query).toHaveBeenCalledWith({ id: 'tab1' }, expect.objectContaining({}));
    expect(c.api.tab.value).toBe(TAB);
    c.dispose();
  });

  it('fetches once setActive(true) latches the gate for a tab that started inactive', async () => {
    const { c, query } = setup({ initialActive: false });
    await flush();
    expect(query).not.toHaveBeenCalled();

    c.api.setActive(true);
    await flush();
    expect(query).toHaveBeenCalledTimes(1);
    expect(c.api.tab.value).toBe(TAB);
    c.dispose();
  });

  it('keeps the subscription attached and the record intact after setActive(false)', async () => {
    const { c } = setup({ initialActive: true });
    await flush();
    expect(c.api.tab.value).toBe(TAB);

    // The tab is switched away from, so `isActive` goes false. The latch must hold.
    c.api.setActive(false);
    await flush();

    // If `setActive` un-latched (`hasBeenActive.set(false)`), this would read `undefined`: the
    // detach that blanks the panel. The latch keeps it `TAB`.
    expect(c.api.tab.value).toBe(TAB);
    expect(c.api.isError.value).toBe(false);
    c.dispose();
  });
});
