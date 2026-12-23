/**
 * Copy, chart and export in a detached window, with exact values.
 *
 * A Long beyond 2^53 and a Decimal128 are the two values a double would round. The detached window
 * runs the query over its own client, and its copy, its export and its chart keep both exact: the
 * copy writes Extended JSON with each document's exact types, the export writes the digits, the
 * detached chart member notes that it rounds them, and a chart saved there lands on the tab with
 * the run's result kept. A Long in an object the script built reaches the result as a rounded
 * number with a mark, and the chart notes it too. An inline edit open in the detached window writes
 * nothing to another document after a run the window did not start.
 *
 * The export case sets the dropdown's inputs itself: the bridge that pushes them is React, which
 * this suite does not render (`exportResultDropdown.bridge.client.test.tsx` covers the push).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import {
  arrangeConnection,
  openCollectionTab,
  type queryTabMember,
  typeQueryCode
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { Decimal128, Long, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// A detach opens a Tauri webview, which the runner has not; the detached root is built here.
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    readonly label: string;
    constructor(label: string) {
      this.label = label;
    }
    static async getByLabel() {
      return null;
    }
  }
}));

const COLLECTION = 'ledger';
const BIG = '9007199254740993';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let tabId: string;
let detached: ReturnType<IntegrationHarness['openDetachedRoot']>;

beforeAll(async () => {
  fixture = await seedDatabase('detached-results', {
    [COLLECTION]: [
      { _id: 1, status: 'paid', big: Long.fromString(BIG), price: Decimal128.fromString('284.90') },
      { _id: 2, status: 'open', big: Long.fromNumber(5), price: Decimal128.fromString('12.10') }
    ]
  });
  harness = await createIntegrationHarness();
  const target = await arrangeConnection(harness, {
    label: 'detached-results',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  await typeQueryCode(harness, tabId, `db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
  await harness.root.api.detachTab(tabId);
  detached = harness.openDetachedRoot(tabId);
  await waitFor(() => detached.root.api.tabs.items.peek().length === 1, {
    label: 'the detached tab member'
  });
  await detached.root.api.runs().execute(tabId);
  await waitFor(() => viewer().documentCount.peek() === 2, { label: 'the detached run' });
}, 120_000);

afterAll(async () => {
  detached?.dispose();
  await harness?.dispose();
  await fixture?.drop();
  await stopSharedSidecar();
});

function viewer() {
  return (detached.root.api.tabs.get(tabId) as ReturnType<typeof queryTabMember>).resultViewer;
}

function documents(): Record<string, unknown>[] {
  return (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];
}

/** The detached window's chart member, built over the result shown now. */
async function chartMember(): Promise<ChartViewApi> {
  const view = viewer();
  view.onViewChange(ViewType.TREE);
  await waitFor(() => !view.views.items.peek().some((m) => m.key === ViewType.CHART), {
    label: 'the previous chart member disposed'
  });
  view.onViewChange(ViewType.CHART);
  await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.CHART), {
    label: 'the chart member'
  });
  const member = view.views.items.peek().find((m) => m.key === ViewType.CHART);
  return member?.api as ChartViewApi;
}

/** Run `code` in the detached window and wait for its result. */
async function runDetached(code: string, until: () => boolean, label: string): Promise<void> {
  const member = detached.root.api.tabs.get(tabId) as ReturnType<typeof queryTabMember>;
  member.onCodeChange(code);
  await member.flushCode();
  await detached.root.api.runs().execute(tabId);
  await waitFor(() => viewer().tab.peek().result?.executing === false && until(), { label });
}

describe('a detached window', () => {
  it('keeps a Long beyond 2^53 and a Decimal128 wrapped in its result', () => {
    expect(documents()[0]).toMatchObject({
      big: { $numberLong: BIG },
      price: { $numberDecimal: '284.90' }
    });
  });

  it('copies the documents as exact Extended JSON', async () => {
    detached.fakes.clipboard.written.length = 0;
    viewer().resultActions.copySelection(documents());
    await waitFor(() => detached.fakes.clipboard.written.length === 1, { label: 'the copy' });
    const copied = JSON.parse(detached.fakes.clipboard.written[0] as string) as unknown[];
    expect(copied[0]).toMatchObject({
      big: { $numberLong: BIG },
      price: { $numberDecimal: '284.90' }
    });
    // The second document's Long fits a number, so the text shows 5; its mark keeps the type.
    expect(copied[1]).toMatchObject({ big: { $numberLong: '5' } });
  });

  it('exports the loaded documents with the exact digits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-detached-export-'));
    try {
      const file = join(dir, 'ledger.json');
      const child = viewer().exportDropdown.peek();
      if (!child) throw new Error('no export dropdown');
      child.setData(viewer().tab.peek().result?.value);
      child.setDocumentCount(viewer().documentCount.peek());
      child.setTabId(tabId);
      child.setResultOperationId(viewer().tab.peek().result?.operationId ?? null);
      child.setTabCode(viewer().tab.peek().code);
      child.setTabTitle('ledger');
      child.setHasMore(false);
      child.setRequestClose(() => {});
      detached.fakes.dialog.nextSaveFile = file;
      await child.onExportLoaded({ format: 'json', label: 'JSON' });
      expect(existsSync(file)).toBe(true);
      const text = readFileSync(file, 'utf8');
      expect(text).toContain(BIG);
      expect(text).toContain('284.90');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('notes the two values its chart rounds, and saves a count chart on the tab', async () => {
    const chart = await chartMember();
    chart.onSave({
      chartType: 'bar',
      xAxisField: 'status',
      yAxisFields: ['big', 'price'],
      aggregation: 'sum'
    });
    expect(chart.roundingNote.peek()).toContain('The chart rounds "big", "price"');
    chart.onSave({
      chartType: 'bar',
      xAxisField: 'status',
      yAxisField: 'big',
      aggregation: 'count'
    });
    expect(chart.roundingNote.peek()).toBeNull();

    viewer().onChartConfigSave({ chartType: 'bar', xAxisField: 'status', aggregation: 'count' });
    await vi.waitFor(
      async () => {
        const saved = await harness.trpc.tab.get.query({ id: tabId });
        expect(saved?.type === 'query' && saved.result?.chartConfig?.xAxisField).toBe('status');
      },
      { timeout: 15_000 }
    );
    const tab = await harness.trpc.tab.get.query({ id: tabId });
    expect(tab?.type === 'query' && tab.result?.value).toHaveLength(2);
  });

  it('notes a Long the script put in an object it built, which the text shows rounded', async () => {
    await runDetached(
      `db.collection('${COLLECTION}').find({}).sort({ _id: 1 }).toArray().then((ds) => ds.map((d) => ({ status: d.status, n: d.big })))`,
      () => documents()[0]?.['n'] !== undefined && documents()[0]?.['_id'] === undefined,
      'the built objects'
    );
    // The text holds the rounded number; the result's mark keeps the digits.
    expect(typeof documents()[0]?.['n']).toBe('number');
    const chart = await chartMember();
    chart.onSave({ chartType: 'bar', xAxisField: 'status', yAxisField: 'n', aggregation: 'sum' });
    expect(chart.roundingNote.peek()).toContain('"n": it holds 64-bit integers beyond 2^53');
  });

  it('exports that Long with its digits, and refuses rows a later run replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-detached-export-'));
    try {
      const child = viewer().exportDropdown.peek();
      if (!child) throw new Error('no export dropdown');
      // The bridge's pushes, from the detached window's own result.
      child.setData(viewer().tab.peek().result?.value);
      child.setDocumentCount(viewer().documentCount.peek());
      child.setTabId(tabId);
      child.setResultOperationId(viewer().tab.peek().result?.operationId ?? null);
      child.setRequestClose(() => {});
      const exact = join(dir, 'built.json');
      detached.fakes.dialog.nextSaveFile = exact;
      await child.onExportLoaded({ format: 'json', label: 'JSON' });
      expect(readFileSync(exact, 'utf8')).toContain(BIG);

      // Another window runs the tab; the detached window's rows still name the old result.
      const before = viewer().tab.peek().result?.operationId;
      await harness.trpc.tab.execute.mutate({ id: tabId, operationId: crypto.randomUUID() });
      await waitFor(() => viewer().tab.peek().result?.operationId !== before, {
        label: 'the new run, in the detached window'
      });
      child.setResultOperationId(before ?? null);
      const stale = join(dir, 'stale.json');
      detached.fakes.dialog.nextSaveFile = stale;
      detached.fakes.toasts.length = 0;
      await child.onExportLoaded({ format: 'json', label: 'JSON' });
      expect(existsSync(stale)).toBe(false);
      expect(detached.fakes.toasts.at(-1)).toMatchObject({
        level: 'error',
        message: 'Export failed',
        detail: expect.stringContaining('the query ran again')
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes nothing to another document from an edit open across a run it did not start', async () => {
    await runDetached(
      `db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`,
      () => documents()[0]?.['_id'] === 1,
      'the ledger by _id'
    );
    viewer().onViewChange(ViewType.TREE);
    viewer().onValueEdit('doc[0].status', 'paid');
    viewer().onEditValueChange('edited-in-the-detached-window');

    // Another window runs the tab with the documents in the other order: position 0 is now _id 2.
    await harness.trpc.tab.setCode.mutate({
      id: tabId,
      code: `db.collection('${COLLECTION}').find({}).sort({ _id: -1 })`
    });
    await harness.trpc.tab.execute.mutate({ id: tabId, operationId: crypto.randomUUID() });
    await waitFor(() => documents()[0]?.['_id'] === 2, {
      label: 'the other order, in the detached window'
    });
    await viewer().onSaveAndClose();

    const client = new MongoClient(MONGO_URI);
    try {
      const written = await client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .countDocuments({ status: 'edited-in-the-detached-window' });
      expect(written).toBe(0);
    } finally {
      await client.close();
    }
    expect(viewer().editingState.peek()).toBeNull();
  });
});
