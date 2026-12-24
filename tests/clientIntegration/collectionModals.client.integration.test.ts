/**
 * The collection and database modals: `createIndexModal`, `validationRulesModal`, `schemaModal`,
 * `createCollectionModal`, `renameCollectionModal` and `renameDatabaseModal`.
 *
 * They are batched into one file because they are one story: six small **P · S · C** modals that
 * each write to MongoDB through the sidecar and then invalidate the tree the sidebar reads. Every
 * assertion here is either a row in Mongo (read back with the driver), a row in the sidecar's
 * synced tree, or the toast the user is shown.
 *
 * Two mechanics worth knowing before adding cases here:
 *
 *  1. **Each of these closes itself on success** (`deps.modals.close(modalId)` after an awaited
 *     `connectionsQuery.invalidate()`), so a successful case ends with the member gone, and a
 *     failing one ends with the modal still open, which is what the failure cases assert.
 *  2. **`getDbSchemas` answers from the sidecar's stored rows**, so the index modal's field
 *     autocomplete is empty until something analyses the collection, which is what the schema
 *     modal's case does, in the same file, before the autocomplete case reads it.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { createCollectionModalController } from '@renderer/features/modals/collection/createCollectionModal/createCollectionModal.controller';
import type { MongoCreateIndexApi } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import type { renameCollectionModalController } from '@renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller';
import type { schemaModalController } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import type { validationRulesController } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller';
import type { renameDatabaseModalController } from '@renderer/features/modals/database/renameDatabaseModal/renameDatabaseModal.controller';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import { cachedNames } from '@tests/clientIntegration/catalogReads';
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
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/** MongoDB's branch of the window; the SQL branch has tests of its own. */
type CreateIndexApi = MongoCreateIndexApi;
type ValidationRulesApi = CtrlApi<typeof validationRulesController>;
type SchemaApi = CtrlApi<typeof schemaModalController>;
type CreateCollectionApi = CtrlApi<typeof createCollectionModalController>;
type RenameCollectionApi = CtrlApi<typeof renameCollectionModalController>;
type RenameDatabaseApi = CtrlApi<typeof renameDatabaseModalController>;

const COLLECTION = 'orders';
const LABEL = 'collection-modals';

const SEED = [
  { _id: 'o1', region: 'eu', amount: 10, meta: { tier: 'gold' } },
  { _id: 'o2', region: 'us', amount: 20, meta: { tier: 'silver' } },
  { _id: 'o3', region: 'eu', amount: 30, meta: { tier: 'gold' } }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function closeModal(id: string): Promise<void> {
  if (harness.root.api.modal.api.peek() === null) return;
  harness.fakes.deps.modals?.close(id);
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: `${id} disposed` });
}

/** How many times `path` crossed the wire — for the whole FILE (trap 31). */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/** The collection's indexes as MongoDB holds them. */
async function indexNames(collectionName = COLLECTION): Promise<string[]> {
  return await withMongo(async (client) =>
    (await client.db(fixture.dbName).collection(collectionName).indexes()).map(
      (index) => index.name as string
    )
  );
}

beforeAll(async () => {
  fixture = await seedDatabase('collectionmodals', { [COLLECTION]: SEED });
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: LABEL,
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
}, 180_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
  harness.fakes.confirm.answer = true;
});

/**
 * Empty the stack after every case, whatever it left behind. The published stack is
 * module-global and `close(id)` pops only that id — so a case that fails before its own close
 * leaves an entry underneath, and every later case's "the modal closed" wait then watches the
 * WRONG member. That cascade cost the first draft of this file six red cases.
 */
afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, {
    label: 'an empty modal stack'
  });
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the schema modal', () => {
  it('analyses the collection for real and stores what it found', async () => {
    const modal = await openModal<SchemaApi, 'analyze-schema'>(harness, 'analyze-schema', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });
    // Nothing stored yet — syncing a collection creates the row with an empty field list.
    expect(modal.schema.peek()?.fields ?? []).toEqual([]);

    modal.setSampleSize(100);
    const analysing = modal.handleAnalyze();
    await waitFor(() => modal.isAnalyzing.peek() === true, { label: 'the analysis starting' });
    expect(modal.analysisProgress.peek()?.description).toBe('Starting analysis...');
    await analysing;

    // A real `analyzeSchema` over the seeded documents, and the modal reads its own result.
    const fields = modal.schema.peek()?.fields ?? [];
    expect(fields.map((field) => field.name).sort()).toEqual(['_id', 'amount', 'meta', 'region']);
    expect(modal.isAnalyzing.peek()).toBe(false);

    // The search box filters what the view lists, and the copy hands the JSON to the clipboard.
    modal.searchTerm.set('region');
    harness.fakes.clipboard.written.length = 0;
    modal.handleCopySchema();
    expect(harness.fakes.clipboard.written).toHaveLength(1);
    expect(JSON.parse(harness.fakes.clipboard.written[0]!)).toBeTruthy();

    // The rules are saved with the collection, and they apply to the stored sample at once:
    // no new analysis is needed for a looser ratio to give `region` its values.
    modal.setRulesDraft((previous) => ({ ...previous, enabled: true, maxValues: 50, maxRatio: 1 }));
    modal.commitRules();
    await waitFor(
      () =>
        (modal.schema.peek()?.fields ?? []).find((field) => field.name === 'region')?.enumValues
          ?.length === 2,
      { label: 'the rules applied to the stored sample' }
    );
    const region = (modal.schema.peek()?.fields ?? []).find((field) => field.name === 'region');
    expect(region?.enumValues?.slice().sort()).toEqual(['eu', 'us']);

    // A value edit goes over the wire, and the next analysis keeps it.
    await modal.editCuration({ kind: 'addValue', path: ['region'], value: 'apac' });
    await modal.handleAnalyze();
    expect(
      (modal.schema.peek()?.fields ?? []).find((field) => field.name === 'region')?.enumValues
    ).toContain('apac');

    await closeModal('analyze-schema');
  }, 120_000);

  /**
   * The four arms the case above cannot reach. Three of them hang off the cancel path, and no slow
   * analysis is needed: `task.start()` is synchronous, so the operation id exists the instant
   * `handleAnalyze()` is called, and the cancel can be issued in the same turn without racing
   * anything.
   */
  it('cancels an analysis, and reports every failure except a cancellation', async () => {
    const modal = await openModal<SchemaApi, 'analyze-schema'>(harness, 'analyze-schema', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });

    // Nothing in flight: `handleCancel` returns before the wire, because there is no operation
    // id to cancel.
    const cancelsBefore = wireCalls('operations.cancelTask');
    await modal.handleCancel();
    expect(wireCalls('operations.cancelTask')).toBe(cancelsBefore);

    // With one in flight it cancels for real, and `isCancelPending` is the flag the view's
    // "Cancelling…" label reads (the reason this controller keeps its own `cancelTask` mutation
    // instead of using `longTask`'s fire-and-forget one).
    const analysing = modal.handleAnalyze();
    expect(modal.isAnalyzing.peek()).toBe(true);
    const cancelling = modal.handleCancel();
    expect(modal.isCancelPending.peek()).toBe(true);
    await cancelling;
    expect(wireCalls('operations.cancelTask')).toBe(cancelsBefore + 1);
    await analysing;
    // The `finally` clears the run whichever way the analysis ended.
    expect(modal.isAnalyzing.peek()).toBe(false);
    expect(modal.isCancelPending.peek()).toBe(false);

    // A rejection whose MESSAGE names a cancellation is deliberately silent — the user asked for
    // it. F, because the branch input is the server's message and the real race (a cancel
    // landing before a three-document analysis finishes) is not arrangeable.
    harness.fakes.toasts.length = 0;
    harness.faults.failNext(
      'connectionTree.analyzeSchema',
      new Error('Operation cancelled by user')
    );
    await modal.handleAnalyze();
    expect(harness.fakes.toasts).toEqual([]);

    // A curation edit that cannot be saved says so, and leaves the schema as it was.
    const before = modal.schema.peek();
    harness.faults.failNext('connectionTree.editSchemaCuration', new Error('disk full'));
    await modal.editCuration({ kind: 'setMode', path: ['region'], mode: 'never' });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not save the change'
    });
    expect(modal.schema.peek()).toBe(before);

    await closeModal('analyze-schema');

    // Aimed at a collection the tree does not have — what a modal left open while another
    // window drops the collection is looking at. Nothing is stored, so the copy has nothing to
    // write and stays quiet…
    const orphan = await openModal<SchemaApi, 'analyze-schema'>(harness, 'analyze-schema', {
      connectionId: 'no-such-connection',
      dbName: fixture.dbName,
      collectionName: 'ghost'
    });
    expect(orphan.schema.peek()).toBeNull();
    harness.fakes.clipboard.written.length = 0;
    harness.fakes.toasts.length = 0;
    orphan.handleCopySchema();
    expect(harness.fakes.clipboard.written).toEqual([]);
    expect(harness.fakes.toasts).toEqual([]);

    // …and an analysis of it is a real refusal (E — `requireConnection`), which is the other arm
    // of the `isCancellation` guard: logged and toasted.
    await orphan.handleAnalyze();
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    expect(harness.fakes.toasts.at(-1)?.message).toBe('Analysis failed');
    expect(orphan.isAnalyzing.peek()).toBe(false);

    await closeModal('analyze-schema');
  }, 120_000);
});

describe('the create-index modal', () => {
  const open = async (initialKeys?: Record<string, number>) =>
    await openModal<CreateIndexApi, 'create-index'>(harness, 'create-index', {
      connectionId: target.connectionId,
      connectionName: LABEL,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      ...(initialKeys ? { initialKeys } : {})
    });

  it('edits its field rows, and previews the index it would create', async () => {
    const modal = await open();
    // One empty row to start, and nothing to preview from it.
    expect(modal.fields.peek()).toHaveLength(1);
    expect(modal.previewKeys.peek()).toBeNull();
    expect(modal.previewOptions.peek()).toBeNull();
    // The autocomplete comes off the schema the previous describe analysed.
    await waitFor(() => modal.availableFieldOptions.peek().length > 0, {
      label: 'the field options'
    });
    const optionValues = modal.availableFieldOptions
      .peek()
      .map((option) => (typeof option === 'string' ? option : option.value));
    expect(optionValues).toContain('region');
    // Dotted paths too, which is what makes an index on a nested field discoverable.
    expect(optionValues).toContain('meta.tier');

    const first = modal.fields.peek()[0]!;
    modal.updateFieldName(first.id, 'region');
    expect(modal.previewKeys.peek()).toEqual({ region: 1 });
    modal.toggleFieldOrder(first.id);
    expect(modal.previewKeys.peek()).toEqual({ region: -1 });
    modal.toggleFieldOrder(first.id);

    // The last row cannot be removed — an index needs at least one field.
    modal.removeField(first.id);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'At least one field is required'
    });
    expect(modal.fields.peek()).toHaveLength(1);

    modal.addField();
    const second = modal.fields.peek()[1]!;
    modal.updateFieldName(second.id, 'amount');
    expect(Object.keys(modal.previewKeys.peek() ?? {})).toEqual(['region', 'amount']);

    // Reordering rows reorders the KEYS, which is what makes a compound index prefix-usable.
    modal.moveFieldDown(0);
    expect(Object.keys(modal.previewKeys.peek() ?? {})).toEqual(['amount', 'region']);
    modal.moveFieldUp(1);
    expect(Object.keys(modal.previewKeys.peek() ?? {})).toEqual(['region', 'amount']);
    // …and the ends are no-ops rather than errors.
    modal.moveFieldUp(0);
    modal.moveFieldDown(1);
    expect(Object.keys(modal.previewKeys.peek() ?? {})).toEqual(['region', 'amount']);

    // Removing a row now works, since there are two.
    modal.removeField(second.id);
    expect(modal.fields.peek()).toHaveLength(1);

    // Every option shows up in the preview only when it is set.
    modal.indexName.set('by_region');
    modal.unique.set(true);
    modal.sparse.set(true);
    expect(modal.previewOptions.peek()).toEqual({
      name: 'by_region',
      unique: true,
      sparse: true
    });
    // An invalid partial filter is left OUT of the preview rather than crashing it…
    modal.partialFilterExpression.set('{ not json');
    expect(modal.previewOptions.peek()).not.toHaveProperty('partialFilterExpression');
    // …and a valid one is parsed into it.
    modal.partialFilterExpression.set('{ "amount": { "$gt": 5 } }');
    expect(modal.previewOptions.peek()).toHaveProperty('partialFilterExpression', {
      amount: { $gt: 5 }
    });

    await closeModal('create-index');
  }, 90_000);

  it('creates a real index, and refuses the three shapes that cannot be one', async () => {
    const modal = await open();
    const before = await indexNames();

    // Nothing typed.
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter at least one field name'
    });

    // The same field twice.
    const first = modal.fields.peek()[0]!;
    modal.updateFieldName(first.id, 'region');
    modal.addField();
    modal.updateFieldName(modal.fields.peek()[1]!.id, 'region');
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Duplicate field names are not allowed'
    });

    // An unparseable partial filter — the preview swallowed it, the submit does not.
    modal.updateFieldName(modal.fields.peek()[1]!.id, 'amount');
    modal.partialFilterExpression.set('{ not json');
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Invalid partial filter expression JSON'
    });
    expect(await indexNames()).toEqual(before);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    // And a real compound, unique, partial index — created in MongoDB, named by the sidecar,
    // after which the modal closes itself. (An empty name is the other arm: MongoDB derives one,
    // which is what the toast then reports.)
    modal.partialFilterExpression.set('{ "amount": { "$gt": 5 } }');
    modal.indexName.set('region_amount_partial');
    modal.unique.set(true);
    await modal.submit();

    expect(
      harness.fakes.toasts.some((toast) => toast.message.includes('created successfully'))
    ).toBe(true);
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
    const after = await withMongo(async (client) =>
      (await client.db(fixture.dbName).collection(COLLECTION).indexes()).find(
        (index) => index.name === 'region_amount_partial'
      )
    );
    expect(after).toMatchObject({
      key: { region: 1, amount: 1 },
      unique: true,
      partialFilterExpression: { amount: { $gt: 5 } }
    });
  }, 120_000);

  it('prefills its rows from an existing index, and reports a rejected create', async () => {
    // "Edit index" hands the current keys in, including a descending one.
    const modal = await open({ region: 1, amount: -1 });
    expect(modal.fields.peek().map((field) => [field.field, field.order])).toEqual([
      ['region', 1],
      ['amount', -1]
    ]);
    // The prefilled ids are 1..n, and a row added afterwards must not collide with them.
    modal.addField();
    const ids = modal.fields.peek().map((field) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    modal.removeField(ids.at(-1)!);

    // E — a real rejection: an index with the same keys under a different name.
    modal.indexName.set('region_amount_partial');
    harness.fakes.toasts.length = 0;
    await modal.submit();
    await waitFor(
      () =>
        harness.fakes.toasts.some((toast) => toast.message.startsWith('Failed to create index')),
      { label: 'the rejection toast' }
    );
    // The modal stays open so the name or the keys can be corrected.
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    await closeModal('create-index');
  }, 90_000);
});

describe('the validation-rules modal', () => {
  const open = async () =>
    await openModal<ValidationRulesApi, 'validation-rules'>(harness, 'validation-rules', {
      connectionId: target.connectionId,
      connectionName: LABEL,
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });

  it('writes a real validator, edits it, and removes it after asking', async () => {
    const modal = await open();
    await waitFor(() => modal.validation.data.peek() !== undefined, {
      label: 'the current rules'
    });
    // Nothing yet: no validator, so nothing is active and nothing has changed.
    expect(modal.hasValidator.peek()).toBe(false);
    expect(modal.isActive.peek()).toBe(false);
    expect(modal.hasChanges.peek()).toBe(false);

    // The template is what the empty state offers, and typing anything makes the form dirty.
    modal.handleInsertTemplate();
    expect(modal.hasChanges.peek()).toBe(true);
    expect(modal.validatorJSON.peek()).toContain('$jsonSchema');

    // The JSON error is debounced, so it lands a beat after the keystroke.
    modal.handleValidatorChange('{ not json');
    await waitFor(() => modal.jsonError.peek() !== null, { label: 'the JSON error' });
    modal.handleValidatorChange(
      JSON.stringify({ $jsonSchema: { required: ['region'], properties: {} } })
    );
    await waitFor(() => modal.jsonError.peek() === null, { label: 'the JSON error clearing' });

    modal.handleLevelChange('moderate');
    modal.handleActionChange('warn');
    await modal.handleSave();

    // The rules are on the collection, as MongoDB reports them.
    const options = await withMongo(async (client) => {
      const [info] = (await client
        .db(fixture.dbName)
        .listCollections({ name: COLLECTION })
        .toArray()) as unknown as { options?: Record<string, unknown> }[];
      return info?.options;
    });
    expect(options?.['validationLevel']).toBe('moderate');
    expect(options?.['validationAction']).toBe('warn');
    expect(options?.['validator']).toMatchObject({ $jsonSchema: { required: ['region'] } });

    // A SAVE closes the modal (a remove does not — see below), so the server state has to be
    // read through a fresh member.
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the save closing it'
    });
    const reopened = await open();
    await waitFor(() => reopened.hasValidator.peek() === true, { label: 'the stored validator' });
    expect(reopened.isActive.peek()).toBe(true);
    expect(reopened.hasChanges.peek()).toBe(false);
    expect(reopened.validatorJSON.peek()).toContain('$jsonSchema');

    // Saving with the textarea CLEARED is the other arm of the parse, and it is a REMOVAL.
    // `updateCollectionValidation` omits an empty validator from its `collMod`, so sending `{}`
    // would leave the rules on the collection while the modal closed as if it had cleared them. It
    // routes through `removeCollectionValidation` instead, behind the same confirm the Remove
    // button asks: the outcome is identical and is not undoable here.
    harness.fakes.confirm.answer = false;
    reopened.handleValidatorChange('');
    await reopened.handleSave();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Remove Validation Rules'
    });
    // Declined: nothing written, and the modal stays open on the cleared text.
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    expect(reopened.hasValidator.peek()).toBe(true);

    harness.fakes.confirm.answer = true;
    await reopened.handleSave();
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the empty save closing'
    });
    const readValidator = () =>
      withMongo(async (client) => {
        const [info] = (await client
          .db(fixture.dbName)
          .listCollections({ name: COLLECTION })
          .toArray()) as unknown as { options?: Record<string, unknown> }[];
        return info?.options?.['validator'];
      });
    expect(await readValidator()).toBeUndefined();

    // The Remove BUTTON, over rules put back for it — it differs from the save above in one
    // way that matters: it leaves the modal open on the empty rules.
    const restored = await open();
    await waitFor(() => restored.validation.data.peek() !== undefined, {
      label: 'the rules again'
    });
    restored.handleValidatorChange(
      JSON.stringify({ $jsonSchema: { required: ['region'], properties: {} } })
    );
    await restored.handleSave();
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the restoring save closing'
    });

    const reopenedAgain = await open();
    await waitFor(() => reopenedAgain.hasValidator.peek() === true, {
      label: 'the restored validator'
    });

    // A no on the confirm leaves the validator alone…
    harness.fakes.confirm.answer = false;
    await reopenedAgain.handleRemove();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Remove Validation Rules'
    });
    expect(reopenedAgain.hasValidator.peek()).toBe(true);

    // …and a yes takes it off the collection for real, leaving the modal OPEN on the empty rules.
    harness.fakes.confirm.answer = true;
    await reopenedAgain.handleRemove();
    await waitFor(() => reopenedAgain.hasValidator.peek() === false, {
      label: 'the validator removed'
    });
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    expect(await readValidator()).toBeUndefined();

    await closeModal('validation-rules');
  }, 120_000);

  it('saves the template it offers, unedited', async () => {
    // The one-click path (press "Insert $jsonSchema Template", press Save) must save: MongoDB
    // refuses a template that carries `"required": []` ("keyword 'required' cannot be an empty
    // array"). The case above replaces the template before saving, so it does not test the template
    // itself.
    const modal = await open();
    await waitFor(() => modal.validation.data.peek() !== undefined, { label: 'the current rules' });
    expect(modal.hasValidator.peek()).toBe(false);

    harness.fakes.toasts.length = 0;
    modal.handleInsertTemplate();
    expect(modal.jsonError.peek()).toBeNull();
    await modal.handleSave();

    // A save that MongoDB accepts closes the modal and raises no error.
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the template saving'
    });
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
    const validator = await withMongo(async (client) => {
      const [info] = (await client
        .db(fixture.dbName)
        .listCollections({ name: COLLECTION })
        .toArray()) as unknown as { options?: Record<string, unknown> }[];
      return info?.options?.['validator'] as Record<string, unknown> | undefined;
    });
    expect(validator).toMatchObject({ $jsonSchema: { bsonType: 'object' } });

    // Leave the collection as this describe found it.
    const reopened = await open();
    await waitFor(() => reopened.hasValidator.peek() === true, { label: 'the template stored' });
    harness.fakes.confirm.answer = true;
    await reopened.handleRemove();
    await waitFor(() => reopened.hasValidator.peek() === false, { label: 'the validator removed' });
    await closeModal('validation-rules');
  }, 120_000);
});

describe('the create / rename modals', () => {
  it('creates a collection, refusing an empty and an illegal name', async () => {
    const modal = await openModal<CreateCollectionApi, 'create-collection'>(
      harness,
      'create-collection',
      {
        connectionId: target.connectionId,
        connectionName: LABEL,
        dbName: fixture.dbName
      }
    );
    expect(modal.canCreate.peek()).toBe(false);

    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter a collection name'
    });

    modal.collectionName.set('not a name!');
    expect(modal.canCreate.peek()).toBe(true);
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.message).toContain('can only contain letters');

    modal.collectionName.set('made_by_modal');
    await modal.submit();
    // Created in MongoDB, and the modal closes itself once the tree has been refreshed.
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
    const names = await withMongo(async (client) =>
      (await client.db(fixture.dbName).listCollections().toArray()).map((info) => info.name)
    );
    expect(names).toContain('made_by_modal');
    // …and the cache the tree reads knows about it without anything listing by hand: the
    // create's own follow-up refresh committed it.
    expect(await cachedNames(harness.trpc, target.connectionId, fixture.dbName)).toContain(
      'made_by_modal'
    );
  }, 120_000);

  it('renames a collection, and refuses the name it already has', async () => {
    const modal = await openModal<RenameCollectionApi, 'rename-collection'>(
      harness,
      'rename-collection',
      {
        connectionId: target.connectionId,
        connectionName: LABEL,
        dbName: fixture.dbName,
        currentCollectionName: 'made_by_modal'
      }
    );
    // Seeded with the current name, which is not a rename — so the button is off.
    expect(modal.newCollectionName.peek()).toBe('made_by_modal');
    expect(modal.canRename.peek()).toBe(false);

    // Submitting the unchanged name is refused rather than round-tripped…
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    // …and so is a name Mongo would not take.
    modal.newCollectionName.set('not a name!');
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.message).toContain('can only contain');

    modal.newCollectionName.set('renamed_by_modal');
    expect(modal.canRename.peek()).toBe(true);
    await modal.submit();

    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
    const names = await withMongo(async (client) =>
      (await client.db(fixture.dbName).listCollections().toArray()).map((info) => info.name)
    );
    expect(names).toContain('renamed_by_modal');
    expect(names).not.toContain('made_by_modal');
  }, 120_000);

  it('renames a database by copying it, and refuses an illegal name', async () => {
    const modal = await openModal<RenameDatabaseApi, 'rename-database'>(
      harness,
      'rename-database',
      {
        connectionId: target.connectionId,
        connectionName: LABEL,
        currentDbName: fixture.dbName
      }
    );
    expect(modal.canRename.peek()).toBe(false);

    // The unchanged name is refused before anything is copied…
    modal.newDbName.set(fixture.dbName);
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    // …and so is an illegal one.
    modal.newDbName.set('bad name');
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)?.message).toContain('can only contain');

    // A rename is a COPY, so the sidecar refuses a target that already exists — which a failed
    // earlier run can leave behind.
    const renamed = `${fixture.dbName}_renamed`;
    await withMongo((client) => client.db(renamed).dropDatabase());
    modal.newDbName.set(renamed);
    await modal.submit();

    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal closing',
      timeoutMs: 30_000
    });
    const names = await withMongo(async (client) =>
      (await client.db(renamed).listCollections().toArray()).map((info) => info.name)
    );
    expect(names).toContain(COLLECTION);
    await withMongo((client) => client.db(renamed).dropDatabase());
  }, 180_000);
});
