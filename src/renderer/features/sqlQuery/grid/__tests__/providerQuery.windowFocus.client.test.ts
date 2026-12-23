import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createWindowFocus } from '@renderer/features/sqlQuery/grid/providerQuery.windowFocus';
import { describe, expect, it } from 'vitest';

/**
 * The life of a window read's focus intent: good only for a bar that mounts while the tab is the
 * current tab at the moment the read ends. The intent is driven by two signals, as the grid does.
 */

function setup(options: { current?: boolean } = {}) {
  const phase = signal('idle');
  const isCurrentTab = signal(options.current ?? true);
  const host = defineController((ctx) => createWindowFocus(ctx, phase, isCurrentTab));
  const c = createTestController(host, { deps: {}, props: undefined as never });
  /** Effects run in a microtask. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { c, phase, isCurrentTab, settle };
}

describe('createWindowFocus', () => {
  it('hands the control back once when the read ends on the current tab', async () => {
    const { c, phase, settle } = setup();
    c.api.request('next');
    phase.set('running');
    await settle();
    expect(c.api.take()).toBeNull();
    phase.set('idle');
    await settle();
    expect(c.api.take()).toBe('next');
    expect(c.api.take()).toBeNull();
    c.dispose();
  });

  it('drops the intent when the read ends on a tab in the background', async () => {
    const { c, phase, isCurrentTab, settle } = setup();
    c.api.request('next');
    phase.set('running');
    await settle();
    isCurrentTab.set(false);
    phase.set('idle');
    await settle();
    // The user shows the tab later: nothing is left to take.
    isCurrentTab.set(true);
    expect(c.api.take()).toBeNull();
    c.dispose();
  });

  it('gives nothing to a bar that mounts after the user left the tab', async () => {
    const { c, phase, isCurrentTab, settle } = setup();
    c.api.request('previous');
    phase.set('running');
    await settle();
    phase.set('idle');
    await settle();
    isCurrentTab.set(false);
    expect(c.api.take()).toBeNull();
    isCurrentTab.set(true);
    expect(c.api.take()).toBeNull();
    c.dispose();
  });

  it('keeps the intent when the tab leaves and returns while the read is still running', async () => {
    const { c, phase, isCurrentTab, settle } = setup();
    c.api.request('rowsPerFetch');
    phase.set('running');
    await settle();
    isCurrentTab.set(false);
    isCurrentTab.set(true);
    phase.set('idle');
    await settle();
    expect(c.api.take()).toBe('rowsPerFetch');
    c.dispose();
  });
});
