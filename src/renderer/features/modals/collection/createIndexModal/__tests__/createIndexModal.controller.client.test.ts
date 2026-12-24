/**
 * Covers the compound-key editor (the part with real logic), the two validation paths, and what
 * actually reaches the server.
 *
 * The autocomplete list (`availableFieldOptions`) lives in the controller. The pure
 * `fieldPathOptions` derivation has its own coverage in `createIndexModal.helpers.client.test.ts`, and
 * one case here checks the `createQuery` → computed wiring.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  type CreateIndexControllerProps,
  createIndexController,
  type MongoCreateIndexApi
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import {
  previewParts,
  previewText
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.helpers';
import { collatedIndexName } from '@shared/providers/mongodb/collatedIndexName';
import { indexActionsOf, mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/** Drive the olas `getDbSchemas` for `orders` — the controller reads it via `createQuery`. */
const setSchemas = (fields: { name: string; types: string[] }[]) =>
  dbSchemasQuery.setData(
    'conn-1',
    'shop',
    () => [{ collectionName: 'orders', schema: { fields } }] as never
  );

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: {
  fail?: unknown;
  indexName?: string;
  indexes?: Array<{ name: string; key: Record<string, unknown> }>;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const deps = {
    trpc: {
      connectionTree: {
        createIndex: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'createIndex', input: input as Record<string, unknown> });
            if (opts?.fail !== undefined) throw opts.fail;
            return { indexName: opts?.indexName ?? 'status_1' };
          }
        },
        // A never-resolving fetcher; `setSchemas` drives the query.
        getDbSchemas: { query: () => new Promise<never>(() => {}) },
        // The collection's index list, which a derived name must not repeat.
        getIndexes: { query: async () => opts?.indexes ?? [] }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals };
}

const baseProps: CreateIndexControllerProps = {
  connectionId: 'conn-1',
  connectionName: 'Local MongoDB',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

/** MongoDB's branch: these props carry no `sql`, so the api is MongoDB's. */
const make = (deps: Record<string, unknown>, extra?: Partial<CreateIndexControllerProps>) => {
  const ctrl = createTestController(createIndexController, {
    deps: deps as never,
    props: { ...baseProps, ...extra }
  });
  return ctrl as typeof ctrl & { api: MongoCreateIndexApi };
};

/**
 * The tree refresh this modal fires after its write. `connectionTree.get` is olas-owned, so the
 * seam is the query handle itself, spied at module scope with a per-test reset (a spy created
 * inside the deps factory would accumulate calls across tests). That keeps the assertions about
 * *what the controller asks for* rather than about a fetch.
 */
let invalidateTree: MockInstance;
beforeEach(() => {
  // The sidebar's index list is the database's descriptions.
  invalidateTree = vi.spyOn(catalogDescriptionsQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateTree.mockRestore();
});

describe('createIndexController — the field autocomplete (olas getDbSchemas)', () => {
  it('exposes the collection’s sampled field paths once the schemas load', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    // Nothing loaded yet → empty.
    expect(c.api.availableFieldOptions.value).toEqual([]);

    setSchemas([
      { name: 'status', types: ['string'] },
      { name: 'total', types: ['number'] }
    ]);

    expect(c.api.availableFieldOptions.value.map((o) => o.value)).toEqual(['status', 'total']);
    c.dispose();
  });
});

describe('createIndexController — initial state', () => {
  it('starts with one empty ascending row and no options', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.fields.value).toEqual([{ id: '1', field: '', order: 1 }]);
    expect(c.api.indexName.value).toBe('');
    expect(c.api.unique.value).toBe(false);
    expect(c.api.sparse.value).toBe(false);
    expect(c.api.partialFilterExpression.value).toBe('');
    expect(c.api.previewKeys.value).toBe(null);
    expect(c.api.previewOptions.value).toBe(null);
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
  });

  it('prefills rows from initialKeys, keeping order and direction', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1, createdAt: -1 } });
    expect(c.api.fields.value).toEqual([
      { id: '1', field: 'status', order: 1 },
      { id: '2', field: 'createdAt', order: -1 }
    ]);
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('treats any non -1 direction as ascending', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { score: 0 } });
    expect(c.api.fields.value[0]?.order).toBe(1);
    c.dispose();
  });
});

describe('createIndexController — the compound-key editor', () => {
  it('adds rows with ids that never collide with the prefilled ones', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1, createdAt: -1 } });

    c.api.addField();
    c.api.addField();

    expect(c.api.fields.value.map((field) => field.id)).toEqual(['1', '2', '3', '4']);
    c.dispose();
  });

  it('keeps handing out fresh ids after a removal', () => {
    // A counter, not `Date.now()`: two rows added in the same millisecond would share an id, which
    // breaks both the React key and `removeField`.
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.addField();
    const second = c.api.fields.value[1]!.id;

    c.api.removeField(second);
    c.api.addField();

    const ids = c.api.fields.value.map((field) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(second);
    c.dispose();
  });

  it('refuses to remove the last row', () => {
    const { deps, toast } = makeDeps();
    const c = make(deps);

    c.api.removeField('1');

    expect(c.api.fields.value).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith('At least one field is required');
    c.dispose();
  });

  it('renames and flips the direction of one row only', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1, createdAt: 1 } });

    c.api.updateFieldName('1', 'state');
    c.api.toggleFieldOrder('1');

    expect(c.api.fields.value).toEqual([
      { id: '1', field: 'state', order: -1 },
      { id: '2', field: 'createdAt', order: 1 }
    ]);

    c.api.toggleFieldOrder('1');
    expect(c.api.fields.value[0]?.order).toBe(1);
    c.dispose();
  });

  it('reorders rows, and does nothing at either end', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { a: 1, b: 1, c: 1 } });
    const names = () => c.api.fields.value.map((field) => field.field);

    c.api.moveFieldDown(0);
    expect(names()).toEqual(['b', 'a', 'c']);

    c.api.moveFieldUp(2);
    expect(names()).toEqual(['b', 'c', 'a']);

    c.api.moveFieldUp(0);
    c.api.moveFieldDown(2);
    expect(names()).toEqual(['b', 'c', 'a']);
    c.dispose();
  });
});

describe('createIndexController — the preview', () => {
  it('shows the key document in row order, ignoring blank rows', () => {
    const { deps } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1, createdAt: -1 } });
    c.api.addField();

    expect(c.api.previewKeys.value).toEqual({ status: 1, createdAt: -1 });
    c.dispose();
  });

  it('names the index MongoDB would generate, and nothing while no key is filled', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    // The name field shows this as its placeholder, so an empty form must not suggest a name.
    expect(c.api.defaultIndexName.value).toBe('');

    const withKeys = make(deps, { initialKeys: { customerId: 1, placedAt: -1 } });
    expect(withKeys.api.defaultIndexName.value).toBe('customerId_1_placedAt_-1');

    c.dispose();
    withKeys.dispose();
  });

  it('collects only the options that are set', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.previewOptions.value).toBe(null);

    c.api.indexName.set('by_status');
    c.api.unique.set(true);
    c.api.sparse.set(true);
    c.api.partialFilterExpression.set('{"archived":false}');

    expect(c.api.previewOptions.value).toEqual({
      name: 'by_status',
      unique: true,
      sparse: true,
      partialFilterExpression: { archived: false }
    });
    c.dispose();
  });

  it('leaves an unparseable filter out of the preview rather than failing', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.unique.set(true);
    c.api.partialFilterExpression.set('{archived:');

    expect(c.api.previewOptions.value).toEqual({ unique: true });
    c.dispose();
  });
});

/*
 * The preview drops an unparseable filter, which is only safe if the FIELD says so. Otherwise the
 * modal would show a valid-looking command with the filter missing and nothing marked, and the
 * first signal would be a toast after pressing Create Index.
 */
describe('createIndexController — the partial filter says when it does not parse', () => {
  it('reports nothing while the box is blank, because an optional field is not an error', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    expect(c.api.partialFilterError.value).toBeNull();
    c.api.partialFilterExpression.set('   ');
    expect(c.api.partialFilterError.value).toBeNull();
    c.dispose();
  });

  it('reports unparseable text and holds the submit button', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.fields.value[0]!.field = 'status';
    c.api.updateFieldName(c.api.fields.value[0]!.id, 'status');

    expect(c.api.canSubmit.value).toBe(true);

    c.api.partialFilterExpression.set('{archived:');
    expect(c.api.partialFilterError.value).toBe('Not valid JSON');
    expect(c.api.canSubmit.value).toBe(false);

    c.api.partialFilterExpression.set('{ "archived": false }');
    expect(c.api.partialFilterError.value).toBeNull();
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  // `JSON.parse('[1]')` and `JSON.parse('4')` both succeed, and neither is a filter document.
  it('refuses valid JSON that is not an object', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    for (const text of ['[1]', '4', '"status"', 'null']) {
      c.api.partialFilterExpression.set(text);
      expect(c.api.partialFilterError.value).toBe(
        'Must be a JSON object, like { "status": "active" }'
      );
    }
    c.dispose();
  });
});

describe('createIndexController — submit', () => {
  it('sends the keys and options, then refreshes the tree and closes', async () => {
    const { deps, calls, toast, modals } = makeDeps({
      indexName: 'status_1_total_-1'
    });
    const c = make(deps, { initialKeys: { status: 1 } });
    c.api.addField();
    c.api.updateFieldName('2', 'total');
    c.api.toggleFieldOrder('2');
    c.api.unique.set(true);

    await c.api.submit();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      keys: { status: 1, total: -1 },
      options: { unique: true, sparse: false }
    });
    expect(toast.success).toHaveBeenCalledWith('Index "status_1_total_-1" created successfully');
    expect(invalidateTree).toHaveBeenCalledWith('conn-1', 'shop');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });

  it("opens with an explain offer's collation and sends it, as the query needs it", async () => {
    // The name holds the keys, the locale, the strength and a mark of every other field.
    const NAME = collatedIndexName({ note: 1 }, { locale: 'en', strength: 2 });
    expect(NAME).toMatch(/^note_1_en_2_[0-9a-z]{4}$/);
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      initialKeys: { note: 1 },
      initialCollation: { locale: 'en', strength: 2 }
    });
    // Written as the placeholder writes a collation, with spaces, on one line.
    expect(c.api.collation.value).toBe('{ "locale": "en", "strength": 2 }');
    expect(c.api.previewOptions.value).toEqual({
      name: NAME,
      collation: { locale: 'en', strength: 2 }
    });

    // The server refuses a second note_1 beside a simple one, so the default name holds the
    // collation, and the dialog sends it.
    expect(c.api.defaultIndexName.value).toBe(NAME);
    await c.api.submit();
    expect(calls[0]?.input).toMatchObject({
      keys: { note: 1 },
      options: {
        name: NAME,
        unique: false,
        sparse: false,
        collation: { locale: 'en', strength: 2 }
      }
    });

    // The collation is a JSON object, as the partial filter is.
    c.api.collation.set('{locale:');
    expect(c.api.collationError.value).toBe('Not valid JSON');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.collation.set('{"strength": 2}');
    expect(c.api.collationError.value).toBe('Must name a locale, like { "locale": "en" }');
    c.api.collation.set('');
    expect(c.api.collationError.value).toBeNull();
    c.dispose();
  });

  it("shows and sends an explain offer's name, the one its copied command carries", async () => {
    // MongoDB 8.0: find({note: 'X'}).collation({locale: 'en', strength: 2}).
    const [action] = indexActionsOf(mongodbModel('find-collation-exec.8'));
    const proposal = action?.createIndex;
    if (!proposal?.name || !proposal.collation)
      throw new Error('the fixture offers a collated index');
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      initialKeys: proposal.keys,
      initialCollation: proposal.collation,
      initialName: proposal.name
    });
    expect(action?.sql).toContain(`"name":"${proposal.name}"`);
    expect(c.api.defaultIndexName.value).toBe(proposal.name);
    await c.api.submit();
    expect(calls[0]?.input['options']).toMatchObject({
      name: proposal.name,
      collation: proposal.collation
    });
    c.dispose();
  });

  it('keeps the free name through a space in the collation, and frees a derived one', async () => {
    const indexes = [
      { name: '_id_', key: { _id: 1 } },
      { name: 'status_1_en_2_iu9v', key: { status: 1 } },
      { name: collatedIndexName({ status: 1 }, { locale: 'fr' }), key: { status: 1 } }
    ];
    const { deps } = makeDeps({ indexes });
    const c = make(deps, {
      initialKeys: { status: 1 },
      initialCollation: { locale: 'en', strength: 2 },
      initialName: 'status_1_en_2_iu9v_2'
    });
    // The same settings: a space or another key order keeps the offer's free name.
    c.api.collation.set('{ "locale": "en", "strength": 2 } ');
    expect(c.api.defaultIndexName.value).toBe('status_1_en_2_iu9v_2');
    c.api.collation.set('{"strength":2,"locale":"en"}');
    expect(c.api.defaultIndexName.value).toBe('status_1_en_2_iu9v_2');
    // Another collation derives a name, and a name the list holds gets a number.
    c.api.collation.set('{ "locale": "fr" }');
    await vi.waitFor(() =>
      expect(c.api.defaultIndexName.value).toBe(
        `${collatedIndexName({ status: 1 }, { locale: 'fr' })}_2`
      )
    );
    c.dispose();
  });

  it("keeps an offer's name made free of the list until the keys or the collation change", () => {
    const { deps } = makeDeps();
    const c = make(deps, {
      initialKeys: { status: 1 },
      initialCollation: { locale: 'en', strength: 2 },
      initialName: 'status_1_en_2_abcd_2'
    });
    expect(c.api.indexName.value).toBe('');
    expect(c.api.defaultIndexName.value).toBe('status_1_en_2_abcd_2');
    // An edit of the collation derives the name again, by the function the offer used.
    c.api.collation.set('{ "locale": "fr" }');
    expect(c.api.defaultIndexName.value).toBe(collatedIndexName({ status: 1 }, { locale: 'fr' }));
    c.dispose();
  });

  it('previews the command the window sends: a quoted collection, a backslash, a dotted key', async () => {
    const back = String.fromCharCode(92);
    const collectionName = `orders'archive${back}x`;
    const { deps, calls } = makeDeps();
    const c = make(deps, { collectionName, initialKeys: { 'customer.name': 1 } });
    c.api.collation.set('{ "locale": "fr" }');
    const keys = c.api.previewKeys.value;
    if (!keys) throw new Error('the window has keys');
    const preview = previewText(previewParts(collectionName, keys, c.api.previewOptions.value));
    // Run the preview as the shell would, against a db that records the call.
    const db = {
      collection: (name: string) => ({
        createIndex: (k: unknown, options: unknown) => ({ name, k, options })
      })
    };
    const ran = new Function('db', `return ${preview}`)(db) as {
      name: string;
      k: unknown;
      options: Record<string, unknown>;
    };
    await c.api.submit();
    const sent = calls[0]?.input as Record<string, unknown>;
    expect(ran.name).toBe(sent['collectionName']);
    expect(ran.k).toEqual(sent['keys']);
    // The window sends `unique: false` and `sparse: false`, the server's defaults, which the
    // preview leaves out.
    const options = Object.entries(sent['options'] as Record<string, unknown>);
    expect(ran.options).toEqual(Object.fromEntries(options.filter(([, v]) => v !== false)));
    c.dispose();
  });

  it('trims a field name and an index name before sending them', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.updateFieldName('1', '  status  ');
    c.api.indexName.set('  by_status  ');

    await c.api.submit();

    expect(calls[0]?.input['keys']).toEqual({ status: 1 });
    expect(calls[0]?.input['options']).toMatchObject({ name: 'by_status' });
    c.dispose();
  });

  it('omits the name entirely when it is blank, letting the server derive one', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1 } });
    c.api.indexName.set('   ');

    await c.api.submit();

    expect(calls[0]?.input['options']).not.toHaveProperty('name');
    c.dispose();
  });

  it('sends a parsed partial filter', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1 } });
    c.api.partialFilterExpression.set('{"archived": false}');

    await c.api.submit();

    expect(calls[0]?.input['options']).toMatchObject({
      partialFilterExpression: { archived: false }
    });
    c.dispose();
  });

  it('refuses when every row is blank', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.updateFieldName('1', '   ');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter at least one field name');
    c.dispose();
  });

  it('refuses duplicate field names, including ones that differ only by padding', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1 } });
    c.api.addField();
    c.api.updateFieldName('2', ' status ');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Duplicate field names are not allowed');
    c.dispose();
  });

  it('refuses an unparseable partial filter, unlike the preview', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps, { initialKeys: { status: 1 } });
    c.api.partialFilterExpression.set('{archived:');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Invalid partial filter expression JSON');
    c.dispose();
  });

  it('toasts the server message once and keeps the modal open on failure', async () => {
    const { deps, toast, modals } = makeDeps({
      fail: new Error('index already exists')
    });
    const c = make(deps, { initialKeys: { status: 1 } });

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Failed to create index', {
      detail: 'index already exists'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('modal-1');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });
});
