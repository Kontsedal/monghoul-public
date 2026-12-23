/**
 * Detached windows over the real sidecar. The main root and a detached root each have their own
 * client, as two webviews have, and the tab moves between them only with its text saved.
 *
 * A real detach opens a Tauri webview, which the runner has not: `WebviewWindow` is a fake that
 * records what it was asked to open, and the case builds the detached root itself.
 */

import {
  arrangeConnection,
  openCollectionTab,
  queryTabMember,
  typeQueryCode
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => [] as Array<{ label: string; options: { url?: string } }>);
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    constructor(label: string, options: { url?: string }) {
      opened.push({ label, options });
    }
    static async getByLabel() {
      return null;
    }
  }
}));

const COLLECTION = 'parcels';
const coll = `db.collection('${COLLECTION}')`;

let fixture: SeededCollection;
let harness: IntegrationHarness;
let tabId: string;

beforeAll(async () => {
  fixture = await seedDatabase('detached', {
    [COLLECTION]: [{ _id: 'p1' }, { _id: 'p2' }, { _id: 'p3' }]
  });
  harness = await createIntegrationHarness();
  const target = await arrangeConnection(harness, {
    label: 'detached',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  await typeQueryCode(harness, tabId, `${coll}.find({}).limit(1)`);
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await fixture?.drop();
  await stopSharedSidecar();
});

const detaches = () => harness.faults.observed.filter((op) => op.path === 'window.detachTab');

describe('a detached window', () => {
  it('a failed save keeps the tab in the main window, with its text', async () => {
    const member = queryTabMember(harness, tabId);
    const before = detaches().length;
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('tab.setCode', new Error('workspace database is locked'));
    member.onCodeChange(`${coll}.find({}).limit(5)`);

    await harness.root.api.detachTab(tabId);

    expect(detaches()).toHaveLength(before);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'The tab was not moved to a new window'
    });
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(`${coll}.find({}).limit(5)`);
  }, 60_000);

  it('a detach waits for the text on the wire; the new window reads it and runs it', async () => {
    const member = queryTabMember(harness, tabId);
    const shown = `${coll}.find({}).limit(2)`;
    const hold = harness.faults.holdNext('tab.setCode');
    member.onCodeChange(shown);
    const before = detaches().length;

    const moving = harness.root.api.detachTab(tabId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(detaches()).toHaveLength(before);
    hold.release();
    await moving;
    expect(detaches()).toHaveLength(before + 1);
    expect(opened.at(-1)?.options.url).toBe(`index.html#/detached/${tabId}`);

    const detached = harness.openDetachedRoot(tabId);
    try {
      await waitFor(
        () => {
          const record = detached.root.api.record.peek();
          return record?.type === 'query' && record.code === shown;
        },
        { label: 'the detached window reads the saved text' }
      );
      // One tab member, and no main-window controller.
      await waitFor(() => detached.root.api.tabs.items.peek().length === 1, {
        label: 'the one tab member'
      });
      expect(detached.root.api).not.toHaveProperty('ensureSidebar');

      // Run in the detached window: its own Run action, over its own client.
      await detached.root.api.runs().execute(tabId);
      const detachedMember = detached.root.api.tabs.get(tabId) as ReturnType<typeof queryTabMember>;
      await waitFor(() => detachedMember.resultViewer.documentCount.peek() === 2, {
        label: 'the run in the detached window'
      });

      // Ctrl+K in the detached window: its own palette over its own client lists
      // the collection, and no database row.
      const palette = detached.root.api.ensureCommandPalette();
      palette.open();
      palette.setSearch(`@${COLLECTION}`);
      await waitFor(
        () =>
          (palette.grouped.peek().collection ?? []).some(
            (r) => r.result.kind === 'mongoCollection' && r.result.collectionName === COLLECTION
          ),
        { label: 'the collection row in the detached palette' }
      );
      palette.setSearch(`#${fixture.dbName}`);
      expect(palette.grouped.peek()).toEqual({});

      // Back to the main window, with the text typed here saved first.
      const typedHere = `${coll}.find({}).limit(3)`;
      detachedMember.onCodeChange(typedHere);
      const closedWindowId = await detached.root.api.reattach();
      expect(closedWindowId).not.toBeNull();
      await waitFor(() => harness.root.api.tabs.items.peek().some((item) => item.key === tabId), {
        label: 'the tab is back in the main window'
      });
      await waitFor(() => queryTabMember(harness, tabId).code.peek() === typedHere, {
        label: 'the main window reads the text saved in the detached window'
      });
    } finally {
      detached.dispose();
    }
  }, 90_000);
});
