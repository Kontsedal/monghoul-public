import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { AUTO_RUN_SKIPPED_TEXT } from '@shared/providers/providerTab';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A selection Run of a MongoDB query tab: `tab.execute` runs the selected text only while the saved
 * code holds it at its place, the write confirm's digest is of that text, and the result keeps the
 * place so Load more runs the same part.
 */

const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'monghoul_selection_run';
const CODE = "'first';\n'second'";
const SECOND = { startUtf16: 9, endUtf16: 17, text: "'second'" };

describe('a selection Run of a query tab', () => {
  let app: TestApp;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp(`selection-run-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = seedConnection(app, { name: 'selection', uri: URI });
  });

  afterEach(() => app.cleanup());

  async function addTab(): Promise<string> {
    const tab = await app.caller.tab.addQuery({
      connectionId,
      dbName: DB,
      code: CODE,
      title: 'selection',
      panelId: app.defaultPanelId
    } as never);
    return tab.id;
  }

  /** The coordinator's inputs, with no real run behind them. */
  function spyRuns() {
    return spyOn(app.runtime.queryRunCoordinator, 'run').mockResolvedValue({
      state: 'completed'
    } as never);
  }

  it('runs the selected text with its place, and the whole code with none', async () => {
    expect(CODE.slice(SECOND.startUtf16, SECOND.endUtf16)).toBe(SECOND.text);
    const runs = spyRuns();
    const id = await addTab();
    await app.caller.tab.execute({ id, operationId: 'part', selection: SECOND });
    await app.caller.tab.execute({ id, operationId: 'whole' });
    const [part, whole] = runs.mock.calls.map((call) => call[0]);
    expect(part?.request).toMatchObject({
      text: SECOND.text,
      selection: { startUtf16: SECOND.startUtf16, endUtf16: SECOND.endUtf16 }
    });
    expect(whole?.request).toMatchObject({ text: CODE });
    expect((whole?.request as { selection?: unknown } | undefined)?.selection).toBeUndefined();
  });

  it('refuses a selection the saved code does not hold, and an auto-run with one', async () => {
    const runs = spyRuns();
    const id = await addTab();
    const moved = await rejection(
      app.caller.tab.execute({ id, operationId: 'moved', selection: { ...SECOND, startUtf16: 8 } })
    );
    expect(moved).toMatchObject({ code: 'CONFLICT' });
    const auto = await rejection(
      app.caller.tab.execute({
        id,
        operationId: 'auto',
        origin: 'autoRun',
        selection: SECOND
      })
    );
    expect(auto).toMatchObject({ code: 'BAD_REQUEST' });
    expect(runs).not.toHaveBeenCalled();
  });

  it('an auto-run of a connection with Auto-run on open off is refused, nothing runs', async () => {
    const runs = spyRuns();
    const off = seedConnection(app, { name: 'off', uri: URI, autoRunOnOpen: false } as never);
    const tab = await app.caller.tab.addQuery({
      connectionId: off,
      dbName: DB,
      code: CODE,
      title: 'off',
      panelId: app.defaultPanelId
    } as never);
    const refused = await rejection(
      app.caller.tab.execute({ id: tab.id, operationId: 'auto-off', origin: 'autoRun' })
    );
    expect(refused).toMatchObject({ code: 'PRECONDITION_FAILED', message: AUTO_RUN_SKIPPED_TEXT });
    // A Run of the same tab, and an auto-run of a connection with it on, run.
    await app.caller.tab.execute({ id: tab.id, operationId: 'run-off' });
    await app.caller.tab.execute({ id: await addTab(), operationId: 'auto-on', origin: 'autoRun' });
    expect(runs.mock.calls.map((call) => call[0]?.operationId)).toEqual(['run-off', 'auto-on']);
  });

  it('a confirm of the whole code does not approve a selection run (SD-X)', async () => {
    const runs = spyRuns();
    const id = await addTab();
    const digest = (code: string) =>
      writeConfirmationDigest({ connectionId, configRevision: 1, database: DB, code });
    await app.caller.tab.execute({
      id,
      operationId: 'whole-digest',
      selection: SECOND,
      confirmedWrite: { digest: await digest(CODE) }
    });
    await app.caller.tab.execute({
      id,
      operationId: 'part-digest',
      selection: SECOND,
      confirmedWrite: { digest: await digest(SECOND.text) }
    });
    const [wholeDigest, partDigest] = runs.mock.calls.map((call) => call[0]);
    expect(wholeDigest?.policy).toMatchObject({ bypassWriteProtection: false });
    expect(partDigest?.policy).toMatchObject({ bypassWriteProtection: true });
  });

  it.skipIf(!UP)('the result is the selection’s, and keeps its place', async () => {
    const id = await addTab();
    await app.caller.tab.execute({ id, operationId: 'live-part', selection: SECOND });
    const tab = (await app.caller.tab.get({ id })) as QueryTab;
    expect(tab.result?.error).toBeUndefined();
    expect(tab.result?.value).toBe('second');
    expect(tab.result?.selection).toEqual(SECOND);
    // The run's log row records the selected text: the history shows what ran.
    const [log] = await activityRows(app.caller.operationLogs, { categories: ['query'] });
    expect(log?.requestPreview).toBe(SECOND.text);
    // A run of the whole code leaves no place behind.
    await app.caller.tab.execute({ id, operationId: 'live-whole' });
    const after = (await app.caller.tab.get({ id })) as QueryTab;
    expect(after.result?.selection).toBeUndefined();
  });
});
