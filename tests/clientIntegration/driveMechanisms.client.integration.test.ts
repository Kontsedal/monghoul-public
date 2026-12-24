/**
 * The drive mechanisms, proven.
 *
 * `BRANCHES.md` assigns every feature controller a way to reach its branches from a
 * headless root. An inventory whose mechanisms are only *claimed* is a plan to discover
 * three dead ends halfway through, so each one gets a case here: the smallest honest instance,
 * driven end to end.
 *
 *  - **P (published UI state)**: the modal half of the app, ~700 decision branches behind
 *    27 controllers the tree owns off `workspace/modals/modalStack.ts`. Proven with `create-database`:
 *    opened through `deps.modals.openRegistry` as a controller command opens it, validated,
 *    submitted against real Mongo, and closed by the controller itself.
 *  - **E (server error)**: a real rejection, no fault injection: `createDatabase` against a
 *    connection id the sidecar has never heard of, and an unparseable query.
 *  - **T (tree-local)**: a view child whose branches need neither sidecar nor fake, only
 *    the tree: switching to CHART builds `chartViewController`, whose fields derive from the
 *    documents already loaded, and whose wizard child appears on `onEdit`.
 *
 * Mechanisms **S** (real sidecar state) and **C** (fake capability) are proven by
 * `goldenPath.client.integration.test.ts` (the whole file for S, step 9's cancelled save dialog for C) and
 * are not re-proven here.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import type { CreateDatabaseModalProps } from '@renderer/features/modals/database/createDatabaseModal/createDatabaseModal.controller';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The api of the modal under test, as the collection hands it back: `unknown`, narrowed here. */
interface CreateDatabaseApi {
  dbName: { set(v: string): void; value: string };
  collectionName: { set(v: string): void; value: string };
  canCreate: { peek(): boolean };
  submitting: { peek(): boolean };
  submit(): Promise<void>;
}

const COLLECTION = 'events';
/**
 * How the sidecar's evaluator addresses a collection — and it is the ONLY way: there is no
 * `db.events` shorthand, so `db.events.find()` fails with `undefined is not an object`, which
 * looks like a broken fixture rather than a bad query. The code the sidebar seeds into a new
 * tab uses this same form (`shared/snippetDefaults.ts`).
 */
const DB_COLLECTION = `db.collection('${COLLECTION}')`;
const SEED = [
  { _id: 'e1', kind: 'click', weight: 3 },
  { _id: 'e2', kind: 'view', weight: 7 }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

beforeAll(async () => {
  await installModalCatalog();
  fixture = await seedCollection('mechanisms', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'mechanisms',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
}, 90_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  resetModalCatalog();
});

describe('P — a modal controller the tree owns, opened headlessly', () => {
  it('rejects an invalid name locally, then creates the database for real', async () => {
    const modal = await openModal<CreateDatabaseApi, 'create-database'>(
      harness,
      'create-database',
      {
        connectionId: target.connectionId,
        connectionName: 'mechanisms'
      } as CreateDatabaseModalProps
    );

    // The empty-name branch: `canCreate` is false and `submit` bails with a toast, before
    // any mutation exists to reject.
    expect(modal.canCreate.peek()).toBe(false);
    harness.fakes.toasts.length = 0;
    await modal.submit();
    expect(harness.fakes.toasts).toEqual([
      { level: 'error', message: 'Please enter a database name', duration: undefined }
    ]);

    // The character-rule branch — a space is rejected rather than silently trimmed, which is
    // why the name is sent untrimmed (see the controller's header).
    modal.dbName.set('not valid');
    harness.fakes.toasts.length = 0;
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.message).toContain('can only contain letters');

    // The success branch, all the way into MongoDB. The blank collection name becomes
    // `_init`, because Mongo will not persist an empty database.
    const dbName = `${fixture.dbName}_made`;
    modal.dbName.set(dbName);
    harness.fakes.toasts.length = 0;
    await modal.submit();

    await waitFor(() => harness.fakes.toasts.some((t) => t.level === 'success'), {
      label: 'create-database success toast'
    });
    expect(harness.fakes.toasts.at(-1)?.message).toBe(`Database "${dbName}" created`);

    const client = new MongoClient(MONGO_URI);
    try {
      await client.connect();
      const names = await client.db(dbName).listCollections().toArray();
      expect(names.map((c) => c.name)).toEqual(['_init']);
    } finally {
      await client.close();
      const cleanup = new MongoClient(MONGO_URI);
      await cleanup.connect();
      await cleanup.db(dbName).dropDatabase();
      await cleanup.close();
    }

    // And the modal closed ITSELF (`deps.modals.close(props.modalId)`), which with the stack
    // modelled in `fakeDeps` unpublishes the top — so the tree disposes the controller. That
    // is the same three-point lifetime the component's mount/unmount produced before 7a.
    expect(harness.fakes.modals.closed).toContain('create-database');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'modal member disposed'
    });
  });
});

describe('E — a server error from a real condition', () => {
  it('surfaces a rejected mutation as the modal’s error toast, and keeps the modal open', async () => {
    const modal = await openModal<CreateDatabaseApi, 'create-database'>(
      harness,
      'create-database',
      {
        connectionId: 'no-such-connection',
        connectionName: 'ghost'
      } as CreateDatabaseModalProps
    );

    modal.dbName.set('unreachable');
    harness.fakes.toasts.length = 0;
    await modal.submit();

    // `trpcMutation`'s `errorPrefix` path — a real rejection off the wire, with the
    // sidecar's own message behind it. No fault injection needed for this class.
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    expect(harness.fakes.toasts.at(-1)?.message).toContain('Failed to create database');
    // The catch swallows (the mutation already toasted) and `finally` releases the gauge, so
    // the modal is still open and usable — the branch a `throw` here would break.
    expect(modal.submitting.peek()).toBe(false);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    harness.fakes.deps.modals?.close('create-database');
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal closed' });
  });

  it('surfaces an unparseable query as the tab’s error result', async () => {
    const member = queryTabMember(harness, tabId);

    await executeQueryTab(harness, tabId, {
      code: `${DB_COLLECTION}.find({`,
      until: () => member.resultViewer.tab.peek().result?.error !== undefined,
      label: 'tab:execute-complete carrying an error'
    });

    const result = member.resultViewer.tab.peek().result;
    expect(result?.error).toBeTruthy();
    expect(result?.value).toBeUndefined();
    // The empty-result side of every gauge the header reads: no documents, nothing to export.
    expect(member.resultViewer.documentCount.peek()).toBe(0);
    expect(member.resultViewer.exportDropdown.peek()).toBeNull();
  });
});

describe('T — a view child driven by the tree alone', () => {
  it('builds the chart view on a view switch and derives its fields from the documents', async () => {
    const member = queryTabMember(harness, tabId);
    const viewer = member.resultViewer;

    // Back to a real result: the previous case left an error on the record.
    await executeQueryTab(harness, tabId, {
      code: `${DB_COLLECTION}.find()`,
      until: () => viewer.documentCount.peek() === SEED.length
    });

    expect(viewer.supportedViews.peek()).toContain(ViewType.CHART);
    viewer.onViewChange(ViewType.CHART);

    await waitFor(() => viewer.views.items.peek().some((m) => m.key === ViewType.CHART), {
      label: 'chart member'
    });
    // The member apis are a union across the four view controllers, and the collection's key
    // IS the discriminant — so narrowing by key and asserting the matching api is sound.
    const chart = viewer.views.items.peek().find((m) => m.key === ViewType.CHART)
      ?.api as ChartViewApi;
    expect(chart).toBeDefined();

    // Pure derivation over the data the collection factory seeded it with — no sidecar call,
    // no fake toggled. This is the whole T category: 800-odd decision branches in chartView,
    // tableView, treeView and the palette that need only a constructed controller.
    expect(chart.dataArray.peek()).toHaveLength(SEED.length);
    // Each field carries its inferred TYPE and value stats — the classification the wizards
    // offer axes from, computed here off two real documents.
    expect(chart.fields.peek().map((f) => `${f.path}:${f.type}`)).toEqual([
      '_id:categorical',
      'kind:categorical',
      'weight:numeric'
    ]);

    // And its own child: the editor is a 0-or-1 collection, so entering edit mode brings
    // exactly one editor into being.
    chart.onEdit();
    await waitFor(() => chart.editor.items.peek().length === 1, { label: 'an editor member' });
    expect(chart.isEditing.peek()).toBe(true);
    expect(chart.editor.items.peek()[0]?.key).toBe('editor');
  });
});
