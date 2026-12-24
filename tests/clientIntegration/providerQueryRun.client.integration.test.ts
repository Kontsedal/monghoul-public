/**
 * Run, Stop and Explain of a PostgreSQL draft through the real sidecar and the PostgreSQL fixture.
 * Run takes the statement at the caret and the result reaches the tab through
 * `tab:execute-complete`; Explain shows the plan; an error links to its place, and to the executed
 * text once the draft changed; Stop ends a running read; a write on a read-only profile is refused
 * before it runs; the analysis marks a destructive statement. It also covers a detached window, a
 * move and a restore of a draft, and a suspended draft.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activateTabOptimistically } from '@renderer/data/writes/tabs';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let harness: IntegrationHarness;
let connectionId: string;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Run PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  connectionId = created.id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
});

/** A new draft with `text`, its member active and its record read. */
async function openDraft(text: string): Promise<{ tabId: string; member: ProviderQueryApi }> {
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'the member' });
  const member = harness.root.api.tabs.get(tab.id) as unknown as ProviderQueryApi;
  member.setActive(true);
  await waitFor(() => member.request.peek()?.text === text, { label: 'the record' });
  return { tabId: tab.id, member };
}

/** Put the editor's caret at `offset`, as the SQL editor reports it. */
function caret(tabId: string, offset: number): void {
  harness.fakes.editorBuffer.reportSql(tabId, {
    selectionStart: offset,
    selectionEnd: offset,
    cursorOffset: offset
  });
}

describe.skipIf(!up)('Run, Stop and Explain of a draft over the fixture', () => {
  it('Run takes the statement at the caret; the result reaches the tab; Explain shows a plan', async () => {
    const text = 'SELECT 1 AS a;\nSELECT 2 AS b, 3 AS b';
    const { tabId, member } = await openDraft(text);
    caret(tabId, text.indexOf('2 AS b'));
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the result',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'success') throw new Error('no result');
    // Two columns of one name stay two columns.
    expect(tabularOf(outcome.result)?.columns.map((column) => column.name)).toEqual(['b', 'b']);
    expect(tabularOf(outcome.result)?.rows).toEqual([['2', '3']]);
    expect(member.phase.peek()).toBe('idle');
    expect(member.previous.peek()).toBe(false);

    member.explain();
    await waitFor(
      () => {
        const next = member.outcome.peek();
        return next.kind === 'success' && next.result.operationId !== outcome.result.operationId;
      },
      { label: 'the plan', timeoutMs: 30_000 }
    );
    const plan = member.outcome.peek();
    if (plan.kind !== 'success') throw new Error('no plan');
    expect(tabularOf(plan.result)?.columns.map((column) => column.name)).toEqual(['QUERY PLAN']);
    // The JSON plan opens in MongoDB's Explain view with its scan badge. The
    // plan's reader loads with the first plan (`providerQuery.planMember.ts`).
    await waitFor(() => member.plan.plan.peek() !== null, { label: 'the plan reader' });
    expect(member.plan.view.peek()).toBe('plan');
    expect(member.plan.plan.peek()?.nodeType).toBe('Result');
    await waitFor(() => member.plan.explain.items.peek().length === 1, { label: 'the plan view' });
    member.plan.explain.items.peek()[0]!.api.setData(member.plan.document.peek()!);
    expect(member.plan.explain.items.peek()[0]!.api.analysis.peek().engine).toBe('postgresql');
    expect(member.plan.stats.peek()?.planSummary).toBe('Result');
    member.plan.setView('raw');
    expect(member.plan.view.peek()).toBe('raw');
    expect(member.plan.explain.items.peek()).toHaveLength(0);
  });

  it('an error links to its place, and to the executed text once the draft changed', async () => {
    // A character outside the BMP before the error checks the UTF-16 place.
    const text = "SELECT '😀';\nSELECT * FROM no_such_table";
    const { tabId, member } = await openDraft(text);
    caret(tabId, text.length);
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'error', {
      label: 'the error',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'error') throw new Error('no error');
    expect(outcome.error.sqlState).toBe('42P01');
    await waitFor(() => member.errorLink.peek() !== null, { label: 'the link' });
    expect(member.errorLink.peek()).toEqual({
      kind: 'source',
      offset: text.indexOf('no_such_table')
    });
    expect(member.goToError()).toBe(true);
    expect(harness.fakes.editorBuffer.sqlReveals.at(-1)).toEqual({
      tabId,
      startUtf16: text.indexOf('no_such_table'),
      endUtf16: text.indexOf('no_such_table')
    });

    member.onTextChange(`${text} -- edited`);
    expect(member.previous.peek()).toBe(true);
    expect(member.errorLink.peek()).toEqual({
      kind: 'executed',
      text: 'SELECT * FROM no_such_table',
      position: 'SELECT * FROM '.length
    });
  });

  it('Stop ends a running read, and the tab says it was cancelled', async () => {
    const { member } = await openDraft('SELECT pg_sleep(30)');
    member.run();
    await waitFor(() => member.record.peek()?.execution !== undefined, {
      label: 'the run started',
      timeoutMs: 30_000
    });
    expect(member.phase.peek()).toBe('running');
    member.stop();
    expect(member.phase.peek()).toBe('stopping');
    await waitFor(() => member.outcome.peek().kind === 'cancelled', {
      label: 'the cancel',
      timeoutMs: 30_000
    });
    await waitFor(() => member.phase.peek() === 'idle', { label: 'idle again' });
    // A normal Stop shows no failure toast.
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
  });

  it('a write on a read-only profile is refused before it runs; the analysis marks a destructive one', async () => {
    const text = 'DELETE FROM sales.orders';
    const { tabId, member } = await openDraft(text);
    await waitFor(
      () =>
        (harness.fakes.editorBuffer.sqlMarkers.get(tabId) ?? []).some(
          (marker) =>
            marker.message ===
            'This statement can drop data or change every row. Run asks you to confirm it.'
        ),
      { label: 'the marker', timeoutMs: 10_000 }
    );
    const operations = (await harness.trpc.operations.listOperations.query()).length;
    const asked = harness.fakes.confirm.asked.length;
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'error', {
      label: 'the refusal',
      timeoutMs: 10_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'error') throw new Error('no refusal');
    // A read-only profile refuses before any review: no confirm, nothing registered.
    expect(outcome.error.code).toBe('WRITE_DISABLED');
    expect(outcome.result.writeOutcome).toBe('not-dispatched');
    expect(harness.fakes.confirm.asked.length).toBe(asked);
    expect((await harness.trpc.operations.listOperations.query()).length).toBe(operations);
  });
});

describe.skipIf(!up)('detach, restore and a move of a draft over the fixture', () => {
  it('a detached window shows the result and runs; a move clears it; a new root runs nothing', async () => {
    const other = await harness.trpc.providerProfiles.create.mutate({
      profile: {
        providerId: 'postgresql',
        name: 'Run PG 2',
        color: '#00aa00',
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: fixtureHost(),
          port: FIXTURE_SERVERS.pg18.port,
          database: FIXTURE_DATABASE,
          username: READER.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    const { tabId, member } = await openDraft('SELECT 41 AS n');
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the result',
      timeoutMs: 30_000
    });

    // The sidecar's half of a detach, then the detached window's own root.
    await harness.trpc.window.detachTab.mutate({ tabId });
    const first = harness.openDetachedRoot(tabId);
    let stored: ReturnType<ProviderQueryApi['outcome']['peek']>;
    try {
      await waitFor(() => first.root.api.tabs.items.peek().length === 1, { label: 'the member' });
      const moved = first.root.api.tabs.get(tabId) as unknown as ProviderQueryApi;
      moved.setActive(true);
      await waitFor(() => moved.outcome.peek().kind === 'success', {
        label: 'the shared result'
      });
      // The detached window runs through its own root.
      first.fakes.editorBuffer.reportSql(tabId, {
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0
      });
      const before = moved.outcome.peek();
      moved.run();
      await waitFor(
        () => {
          const next = moved.outcome.peek();
          return (
            next.kind === 'success' &&
            'result' in before &&
            next.result.operationId !== before.result.operationId
          );
        },
        { label: 'the detached run', timeoutMs: 30_000 }
      );

      // A move to the other connection: one save, and the result goes.
      moved.setConnection(other.id);
      await waitFor(() => moved.record.peek()?.connectionId === other.id, {
        label: 'the moved record',
        timeoutMs: 10_000
      });
      await waitFor(() => moved.outcome.peek().kind === 'never', { label: 'no result' });
      expect(moved.connectionName.peek()).toBe('Run PG 2');
      moved.run();
      await waitFor(() => moved.outcome.peek().kind === 'success', {
        label: 'a run on the new connection',
        timeoutMs: 30_000
      });
      stored = moved.outcome.peek();
    } finally {
      first.dispose();
    }
    if (stored.kind !== 'success') throw new Error('no result');

    // A new root reads the stored result and runs nothing (restore).
    const operations = (await harness.trpc.operations.listOperations.query()).length;
    const second = harness.openDetachedRoot(tabId);
    try {
      await waitFor(() => second.root.api.tabs.items.peek().length === 1, { label: 'the member' });
      const restored = second.root.api.tabs.get(tabId) as unknown as ProviderQueryApi;
      restored.setActive(true);
      await waitFor(() => restored.outcome.peek().kind === 'success', {
        label: 'the restored result'
      });
      const shown = restored.outcome.peek();
      expect('result' in shown && shown.result.operationId).toBe(stored.result.operationId);
      expect(restored.record.peek()?.connectionId).toBe(other.id);
      expect(restored.phase.peek()).toBe('idle');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await harness.trpc.operations.listOperations.query()).length).toBe(operations);
    } finally {
      second.dispose();
    }
  });

  it('a suspended draft shows the result of a run that ended while it slept', async () => {
    const { tabId, member } = await openDraft('SELECT pg_sleep(1.5), 7 AS n');
    member.run();
    await waitFor(() => member.phase.peek() === 'running', { label: 'the run' });
    const { tabId: otherId } = await openDraft('SELECT 1');
    await activateTabOptimistically(harness.trpc, { id: otherId });
    await waitFor(() => harness.root.api.tabs.isItemSuspended(tabId), { label: 'suspended' });
    await waitForServer(
      async () =>
        !(await harness.trpc.operations.listOperations.query()).some(
          (op) => op.tabId === tabId && op.status === 'running'
        ),
      { label: 'the run ends', timeoutMs: 30_000 }
    );
    await activateTabOptimistically(harness.trpc, { id: tabId });
    await waitFor(() => !harness.root.api.tabs.isItemSuspended(tabId), { label: 'resumed' });
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the result after the resume',
      timeoutMs: 10_000
    });
    const outcome = member.outcome.peek();
    expect('result' in outcome && tabularOf(outcome.result)?.rows).toEqual([['', '7']]);
    expect(member.phase.peek()).toBe('idle');
  });
});

describe.skipIf(!up)('the export of a SQL result through the sidecar', () => {
  it('writes CSV with every digit and both columns of one name, from the sidecar copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-sql-export-'));
    try {
      const text = "SELECT 9007199254740993::int8 AS n, 'a,b' AS n";
      const { tabId, member } = await openDraft(text);
      caret(tabId, 0);
      member.run();
      await waitFor(() => member.outcome.peek().kind === 'success', {
        label: 'the result',
        timeoutMs: 30_000
      });
      const outcome = member.outcome.peek();
      if (outcome.kind !== 'success') throw new Error('no result');
      // The inputs the header's bridge pushes.
      const child = member.exportDropdown;
      child.setTabId(tabId);
      child.setResultOperationId(outcome.result.operationId);
      child.setDocumentCount(1);
      child.setSqlSource({ hasCut: false });
      child.setRequestClose(() => {});
      const path = join(dir, 'rows.csv');
      harness.fakes.dialog.nextSaveFile = path;
      await child.onExport({ format: 'csv', label: 'CSV' });
      expect(readFileSync(path, 'utf8')).toBe('﻿n,n\n9007199254740993,"a,b"\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.skipIf(!up)('Open table and the chart of a SQL result', () => {
  /** Run a new draft of `text` and answer its member and the run's result. */
  async function ranDraft(text: string) {
    const { tabId, member } = await openDraft(text);
    caret(tabId, 0);
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the result',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'success') throw new Error('no result');
    return { tabId, member, result: outcome.result };
  }

  it("Open table opens the result's table as a Browse draft with no run; a computed column has none", async () => {
    const { member, result } = await ranDraft('SELECT id, visible FROM catalog.plain');
    const background = { kind: 'background', operationId: result.operationId } as const;
    const rows = member.menus.sectionsFor(background).flatMap((section) => section.items);
    expect(rows.map((row) => row.id)).toContain('result.openTable');
    expect(member.menus.dispatch('result.openTable', background)).toBe(true);
    const opened = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).find(
        (tab) =>
          tab.type === 'provider-query' &&
          tab.originResource?.providerId === 'postgresql' &&
          tab.originResource.schema === 'catalog' &&
          tab.originResource.name === 'plain'
      );
    let browse: Awaited<ReturnType<typeof opened>>;
    await waitForServer(
      async () => {
        browse = await opened();
        return browse !== undefined;
      },
      { label: 'the Browse draft', timeoutMs: 15_000 }
    );
    if (browse?.type !== 'provider-query') throw new Error('no Browse draft');
    expect(browse.originResource?.kind).toBe('table');
    const stored = await harness.trpc.tab.get.query({ id: browse.id });
    // Nothing ran: the draft has no result and no run.
    expect(stored?.type === 'provider-query' && stored.result).toBeUndefined();
    expect(stored?.type === 'provider-query' && stored.execution).toBeUndefined();

    const computed = await ranDraft('SELECT id, id + 1 AS next FROM catalog.plain');
    const ids = computed.member.menus
      .sectionsFor({ kind: 'background', operationId: computed.result.operationId })
      .flatMap((section) => section.items.map((row) => row.id));
    expect(ids).not.toContain('result.openTable');
  }, 60_000);

  it('a composite key does not link in a self-join: the server names no alias', async () => {
    const { tabId, member, result } = await ranDraft(
      'SELECT a.y, a.x, b.y AS y2 FROM describe.refers a CROSS JOIN describe.refers b'
    );
    // Both aliases' `y` come back as one table and column, marked: the statement reads the table
    // two times.
    const sources = await harness.trpc.providerTabs.resultSources.query({
      tabId,
      operationId: result.operationId
    });
    expect(sources['c0']).toEqual({ collection: 'describe.refers', column: 'y', repeated: true });
    expect(sources['c2']).toEqual(sources['c0']);
    await waitFor(() => member.references.referencesByCollection.peek().size > 0, {
      label: 'the hints',
      timeoutMs: 15_000
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(member.references.references.peek().size).toBe(0);
  }, 60_000);

  it('a composite key does not link in a self-join that shows each column one time', async () => {
    const { member } = await ranDraft(
      'SELECT a.y, b.x FROM describe.refers a CROSS JOIN describe.refers b'
    );
    await waitFor(() => member.references.referencesByCollection.peek().size > 0, {
      label: 'the hints',
      timeoutMs: 15_000
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(member.references.references.peek().size).toBe(0);
  }, 60_000);

  it("a composite key's first column links; its peek reads the target, and Open writes a draft", async () => {
    // `refers_fk` is (y, x) into the partitioned `describe.parted_target` (b, a).
    const { member } = await ranDraft('SELECT x, y FROM describe.refers');
    await waitFor(() => member.references.references.peek().size > 0, {
      label: 'the links',
      timeoutMs: 15_000
    });
    expect([...member.references.references.peek()].map(([id, hint]) => [id, hint.target])).toEqual(
      [['c1', { collection: 'describe.parted_target', path: 'b', columns: ['b', 'a'] }]]
    );
    expect(member.references.keyValueOf.peek()('c1', (id) => (id === 'c1' ? '15' : '12'))).toEqual([
      '15',
      '12'
    ]);
    member.references.followReference('c1', ['15', '12'], { left: 0, top: 0, bottom: 0 }, false);
    await waitFor(() => member.references.peek.peek()?.status === 'missing', {
      label: 'the peek',
      timeoutMs: 15_000
    });
    member.references.openPeeked();
    const opened = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).find(
        (tab) => tab.type === 'provider-query' && tab.request.text.includes('"parted_target"')
      );
    let draft: Awaited<ReturnType<typeof opened>>;
    await waitForServer(
      async () => {
        draft = await opened();
        return draft !== undefined;
      },
      { label: 'the draft', timeoutMs: 15_000 }
    );
    if (draft?.type !== 'provider-query') throw new Error('no draft');
    expect(draft.request.text).toBe(
      // A new draft opens formatted.
      [
        'SELECT',
        '  *',
        'FROM',
        '  "describe"."parted_target"',
        'WHERE',
        `  "b" = E'15'`,
        `  AND "a" = E'12'`,
        'LIMIT',
        '  100'
      ].join('\n')
    );
    const stored = await harness.trpc.tab.get.query({ id: draft.id });
    expect(stored?.type === 'provider-query' && stored.result).toBeUndefined();
  }, 60_000);

  it('the chart reads the rows by column name with exact values, and its configuration keeps', async () => {
    const { tabId, member } = await ranDraft(
      'SELECT 9007199254740993::int8 AS big, 2::int4 AS small, 1.5::numeric AS amount'
    );
    // The chart's chunk loads with the first Chart view, and the documents come with it.
    member.grid.setView('chart');
    await waitFor(() => member.chart.view.items.peek().length === 1, { label: 'the chart' });
    expect(member.chart.documents.peek()).toEqual([
      { big: { $numberLong: '9007199254740993' }, small: 2, amount: { $numberDecimal: '1.5' } }
    ]);
    const config = {
      chartType: 'bar',
      xAxisField: 'small',
      yAxisField: 'big',
      aggregation: 'sum'
    } as const;
    const chartApi = member.chart.view.items.peek()[0]!.api;
    chartApi.setOnConfigSave(member.chart.saveConfig);
    chartApi.onSave(config);
    expect(chartApi.roundingNote.peek()).toContain('"big"');
    expect(chartApi.roundingNote.peek()).toContain('64-bit integers beyond 2^53');
    await waitForServer(
      async () => {
        const tab = await harness.trpc.tab.get.query({ id: tabId });
        return tab?.type === 'provider-query' && tab.chart?.yAxisField === 'big';
      },
      { label: 'the saved chart' }
    );
  }, 60_000);
});
