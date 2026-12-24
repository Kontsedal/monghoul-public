import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderLayout,
  DEFAULT_PREVIEW_WIDTH,
  DRAWER_SAVE_DEBOUNCE_MS,
  SPLIT_SAVE_DEBOUNCE_MS
} from '@renderer/features/sqlQuery/grid/providerQuery.layout';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The layout a SQL draft keeps with the tab, as a MongoDB tab does: the dragged editor height
 * (`editorSplitSize`) and the preview drawer of the focused row.
 */

const tab = (patch: Partial<ProviderQueryTab> = {}) =>
  ({ id: 't1', type: 'provider-query', ...patch }) as ProviderQueryTab;

function setup(stored: Partial<ProviderQueryTab> = {}) {
  const record = signal<ProviderQueryTab | undefined>(tab(stored));
  const mutate = vi.fn(async () => undefined);
  const host = defineController((ctx) => createProviderLayout(ctx, { tabId: 't1', record }));
  const c = createTestController(host, {
    deps: { trpc: { providerTabs: { updateView: { mutate } } } } as never,
    props: undefined as never
  });
  return { layout: c.api, record, mutate, dispose: () => c.dispose() };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the dragged editor height', () => {
  it('has none until a drag; a drag is kept at once and saved 500 ms after the last step', () => {
    const { layout, mutate } = setup();
    expect(layout.editorSplitSize.peek()).toBeUndefined();
    layout.setEditorSplitSize(30.04);
    layout.setEditorSplitSize(32.46);
    expect(layout.editorSplitSize.peek()).toBe(32.5);
    vi.advanceTimersByTime(SPLIT_SAVE_DEBOUNCE_MS - 1);
    expect(mutate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({ tabId: 't1', patch: { editorSplitSize: 32.5 } });
  });

  it('reads the stored height, and a new stored height replaces a drag', () => {
    const { layout, record } = setup({ editorSplitSize: 40 });
    expect(layout.editorSplitSize.peek()).toBe(40);
    layout.setEditorSplitSize(55);
    expect(layout.editorSplitSize.peek()).toBe(55);
    record.set(tab({ editorSplitSize: 20 }));
    expect(layout.editorSplitSize.peek()).toBe(20);
  });

  it('a dispose sends a save that still waits', () => {
    const { layout, mutate, dispose } = setup();
    layout.setEditorSplitSize(25);
    dispose();
    expect(mutate).toHaveBeenCalledWith({ tabId: 't1', patch: { editorSplitSize: 25 } });
  });
});

describe('the preview drawer', () => {
  it('is closed at the default width; the toggle saves at once, a width 300 ms after', () => {
    const { layout, mutate } = setup();
    expect(layout.previewOpen.peek()).toBe(false);
    expect(layout.previewWidth.peek()).toBe(DEFAULT_PREVIEW_WIDTH);
    layout.togglePreview();
    expect(layout.previewOpen.peek()).toBe(true);
    expect(mutate).toHaveBeenLastCalledWith({
      tabId: 't1',
      patch: { previewDrawer: { open: true, width: DEFAULT_PREVIEW_WIDTH } }
    });
    layout.setPreviewWidth(410.6);
    expect(layout.previewWidth.peek()).toBe(411);
    vi.advanceTimersByTime(DRAWER_SAVE_DEBOUNCE_MS);
    expect(mutate).toHaveBeenLastCalledWith({
      tabId: 't1',
      patch: { previewDrawer: { open: true, width: 411 } }
    });
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('opens as the tab stored it, and keeps the focused row it is told', () => {
    const { layout } = setup({ previewDrawer: { open: true, width: 360 } });
    expect(layout.previewOpen.peek()).toBe(true);
    expect(layout.previewWidth.peek()).toBe(360);
    expect(layout.focusedRow.peek()).toBeNull();
    layout.setFocusedRow({ rowIndex: 4, rowNumber: 2 });
    expect(layout.focusedRow.peek()).toEqual({ rowIndex: 4, rowNumber: 2 });
    layout.setFocusedRow(null);
    expect(layout.focusedRow.peek()).toBeNull();
  });
});
