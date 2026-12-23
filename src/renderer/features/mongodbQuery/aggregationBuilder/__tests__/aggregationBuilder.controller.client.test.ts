/**
 * The aggregation builder controller, driven through `createTestController` with one plain deps
 * object. No `vi.mock`: the pure helpers (`collectEnumValues`, `checkWriteProtection`) are imported
 * from their Monaco-free paths, so importing the controller never pulls the editor's `virtual:`
 * module. `computeFieldPathsPerStage` is a dynamic import (it drags `acorn`, 146 KB that stays off
 * the boot path), so the case that reads `fieldPathsPerStage` polls rather than counts ticks.
 *
 * All query payloads (`dbSchemas`, connections) are module constants. A fresh per-call literal
 * defeats structural sharing and can start an effect loop; treat an OOM here as that, not as a
 * product bug.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import { applyOperationEvent, resetOperationsFeed } from '@renderer/data/operationsFeed';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import {
  publishReviewedTabs,
  UNDER_REVIEW_RUN_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { aggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller';
import { isPreviewStale } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.preview';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import type { SaveLanes } from '@renderer/workspace/providers/saveLanes';
import type { ConnectionData } from '@shared/connectionTypes';
import type { BuilderStage } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCHEMAS_USERS_ORDERS: DbSchema[] = [
  { collectionName: 'users', schema: { fields: [], sampleSize: 10, analyzedAt: '2024-01-01' } },
  { collectionName: 'orders', schema: { fields: [], sampleSize: 10, analyzedAt: '2024-01-01' } }
];

const SCHEMA_USERS_NESTED: DbSchema[] = [
  {
    collectionName: 'users',
    schema: {
      fields: [
        { name: 'name', types: ['string'], count: 10 },
        {
          name: 'address',
          types: ['object'],
          count: 10,
          nested: [
            { name: 'city', types: ['string'], count: 10 },
            { name: 'zip', types: ['string'], count: 10 }
          ]
        }
      ],
      sampleSize: 10,
      analyzedAt: '2024-01-01'
    }
  }
];

const SCHEMA_USERS_INDEXED: DbSchema[] = [
  {
    collectionName: 'users',
    schema: {
      fields: [{ name: 'email', types: ['string'], count: 10 }],
      sampleSize: 10,
      analyzedAt: '2024-01-01'
    },
    indexes: [{ name: 'email_1', keys: { email: 1 } }]
  }
];

const SCHEMA_USERS_NO_INDEX: DbSchema[] = [
  {
    collectionName: 'users',
    schema: { fields: [], sampleSize: 10, analyzedAt: '2024-01-01' }
  }
];

/** A connection with write protection enabled for everything. */
const PROTECTED_CONNECTION = {
  id: 'conn-1',
  name: 'Prod',
  serverVersion: '7.0.0',
  writeProtection: { enabled: true }
} as unknown as ConnectionData;

/**
 * Put `PROTECTED_CONNECTION` in the shared `profilesQuery` cache and point the controller's pushed
 * `connectionId` at it. `currentConnection` is a `computed` over the subscription, keyed by the
 * pushed id.
 */
function seedProtectedConnection(c: { setConnectionId: (v: string) => void }) {
  profilesQuery.setData(() => [PROTECTED_CONNECTION] as never);
  c.setConnectionId('conn-1');
}

function mkStage(operator: string, body = '{}', overrides?: Partial<BuilderStage>): BuilderStage {
  return { id: crypto.randomUUID(), operator, body, enabled: true, collapsed: false, ...overrides };
}

function makeDeps(stored: Record<string, string> = {}) {
  const kvStore = new Map(Object.entries(stored));
  const kv = {
    get: (key: string) => kvStore.get(key) ?? null,
    set: vi.fn((key: string, value: string | null) => {
      if (value === null) kvStore.delete(key);
      else kvStore.set(key, value);
    })
  };
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirm = { ask: vi.fn(async (_o: unknown) => true) };
  const tips = { show: vi.fn() };
  const writeText = vi.fn(async (_text: string) => {});
  // The formatter `switchToCode` uses. The code panel shows its answer, and Copy copies it.
  const format = vi.fn(async (code: string) => `formatted(${code})`);
  const setBuilderState = vi.fn(async (_vars: unknown) => ({ success: true }));
  let previewResult: { success: boolean; result: unknown; error?: string; hasMore?: boolean } = {
    success: true,
    result: []
  };
  let previewRejects: string | null = null;
  const executePreview = vi.fn(async (_vars: unknown) => {
    if (previewRejects) throw new Error(previewRejects);
    return previewResult;
  });

  const cancelTask = vi.fn(async (_vars: { operationId: string }) => ({ stopped: true }));
  const requestRevealOnMount = vi.fn(
    (_tabId: string, _locate: (code: string) => number | null) => {}
  );
  const editorModeSwitch = vi.fn((_e: { tabId: string; mode: string }) => {});

  const deps = {
    commands: fakeCommands(() => deps),
    toast,
    confirm,
    tips,
    clipboard: { writeText },
    formatter: { format },
    editorBuffer: { requestRevealOnMount },
    kv,
    events: { editorModeSwitch: { emit: editorModeSwitch } },
    trpc: {
      tab: {
        setBuilderState: { mutate: setBuilderState },
        executePreview: { mutate: executePreview }
      },
      operations: { cancelTask: { mutate: cancelTask } },
      // `profilesQuery` is subscribed by this controller. Its list never resolves, so a landing
      // fetch cannot clobber `seedProtectedConnection`'s synchronous `setData`.
      providerProfiles: {
        ...fakeProfileRoutes(() => [PROTECTED_CONNECTION]),
        list: { query: () => new Promise<never>(() => {}) }
      }
    },
    now: () => Date.now(),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    confirm,
    tips,
    writeText,
    format,
    setBuilderState,
    executePreview,
    cancelTask,
    requestRevealOnMount,
    editorModeSwitch,
    kv,
    setPreviewResult: (r: {
      success: boolean;
      result: unknown;
      error?: string;
      hasMore?: boolean;
    }) => {
      previewResult = r;
    },
    failPreview: (message: string | null) => {
      previewRejects = message;
    }
  };
}

function setup(stored: Record<string, string> = {}) {
  const h = makeDeps(stored);
  const c = createTestController(aggregationBuilderController, {
    deps: h.deps as never,
    props: { tabId: 'tab-1' }
  });
  return { c, ...h };
}

/** Push seed inputs then run the one-shot latch (async for the parse fallback). */
async function seed(
  c: ReturnType<typeof setup>['c'],
  inputs: {
    code?: string;
    dbSchemas?: DbSchema[];
    defaultCollection?: string;
    initialBuilderStages?: BuilderStage[];
    initialBuilderCollectionName?: string;
  } = {}
): Promise<void> {
  if ('code' in inputs) c.api.setCode(inputs.code!);
  if ('dbSchemas' in inputs) c.api.setDbSchemas(inputs.dbSchemas!);
  if ('defaultCollection' in inputs) c.api.setDefaultCollection(inputs.defaultCollection);
  if ('initialBuilderStages' in inputs) c.api.setInitialBuilderStages(inputs.initialBuilderStages);
  if ('initialBuilderCollectionName' in inputs)
    c.api.setInitialBuilderCollectionName(inputs.initialBuilderCollectionName);
  await c.api.seed();
}

describe('aggregationBuilderController', () => {
  describe('initial state', () => {
    it('starts with empty stages', () => {
      const { c } = setup();
      expect(c.api.stages.value).toEqual([]);
      expect(c.api.enabledCount.value).toBe(0);
      expect(c.api.stageIds.value).toEqual([]);
      c.dispose();
    });

    it('initializes collection from initialBuilderCollectionName', async () => {
      const { c } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'users',
        initialBuilderStages: [mkStage('$match')]
      });
      expect(c.api.collectionName.value).toBe('users');
      c.dispose();
    });

    it('falls back to defaultCollection when no initialBuilderCollectionName', async () => {
      const { c } = setup();
      await seed(c, {
        defaultCollection: 'products',
        initialBuilderCollectionName: undefined,
        initialBuilderStages: [mkStage('$match')]
      });
      expect(c.api.collectionName.value).toBe('products');
      c.dispose();
    });

    it('restores stages from initialBuilderStages', async () => {
      const { c } = setup();
      await seed(c, {
        initialBuilderStages: [mkStage('$match', '{ x: 1 }'), mkStage('$sort', '{ y: -1 }')]
      });
      expect(c.api.stages.value).toHaveLength(2);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$sort');
      c.dispose();
    });

    /**
     * `fieldPathsPerStage` is the only value here backed by a dynamic import, because the module
     * behind it (`editor/mongodb/parse/stageFields`) pulls `acorn` + `acorn-loose`, 146 KB.
     * `scripts/checks/boot-budget.ts` gates the reach; these cases gate the behaviour on either side of
     * the load.
     *
     * The window is not a hole: the view reads `fieldPathsPerStage[index] ?? fieldPaths`, so a
     * stage with no entry yet offers the base collection fields.
     */
    describe('the lazily-loaded per-stage field paths', () => {
      it('is empty before the parser chunk lands', () => {
        const { c } = setup();
        // Read synchronously, before the module load can land.
        expect(c.api.fieldPathsPerStage.value).toEqual([]);
        c.dispose();
      });

      it('holds the computed paths once the chunk has loaded', async () => {
        const { c } = setup();
        await seed(c, {
          dbSchemas: SCHEMA_USERS_NESTED,
          defaultCollection: 'users',
          // Two stages, because the value holds the fields ENTERING each stage: a
          // projection's effect shows up at the stage after it, not at itself.
          initialBuilderStages: [mkStage('$project', '{ name: 1 }'), mkStage('$match', '{}')]
        });
        // The base paths come from the schema, so the rest only means anything if they arrived.
        expect(c.api.fieldPaths.value).toContain('name');

        /**
         * POLL, do not count ticks. `import()` is a real module load through vitest's transform
         * pipeline, and it takes an unbounded number of turns: a `for (…) await Promise.resolve()`
         * drain never reaches it, and one `setTimeout(0)` is not enough.
         */
        await vi.waitFor(() => {
          expect(c.api.fieldPathsPerStage.value).toHaveLength(2);
        });

        const perStage = c.api.fieldPathsPerStage.value;
        // Stage 0 is the projection itself, so it still sees everything.
        expect(perStage[0]).toContain('address');
        // Stage 1 is downstream of it, and `address` is gone, which is why this value exists rather
        // than reusing the base paths at every stage. `_id` is there because `$project` keeps it
        // implicitly, as the server does.
        expect(perStage[1]).toEqual(['_id', 'name']);
        c.dispose();
      });
    });

    it('starts with code panel hidden', () => {
      const { c } = setup();
      expect(c.api.showCodePanel.value).toBe(false);
      c.dispose();
    });

    it('starts with autoPreview off', () => {
      const { c } = setup();
      expect(c.api.autoPreview.value).toBe(false);
      c.dispose();
    });

    it('starts with sampleLimit on', () => {
      const { c } = setup();
      expect(c.api.sampleLimit.value).toBe(true);
      c.dispose();
    });

    it('starts with empty stageSearch and null matchingStageIds', () => {
      const { c } = setup();
      expect(c.api.stageSearch.value).toBe('');
      expect(c.api.matchingStageIds.value).toBeNull();
      c.dispose();
    });

    it('has no undo/redo initially', () => {
      const { c } = setup();
      expect(c.api.canUndo.value).toBe(false);
      expect(c.api.canRedo.value).toBe(false);
      c.dispose();
    });

    it('generates aggregate code with the collection name', async () => {
      const { c } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'orders',
        initialBuilderStages: [mkStage('$match')]
      });
      expect(c.api.generatedCode.value).toContain("db.collection('orders')");
      expect(c.api.generatedCode.value).toContain('$match');
      c.dispose();
    });
  });

  describe('seed latch', () => {
    it('dispatches the aggregation-builder tip once at construction', () => {
      const { c, tips } = setup();
      expect(tips.show).toHaveBeenCalledTimes(1);
      expect(tips.show).toHaveBeenCalledWith('aggregation-builder');
      c.dispose();
    });

    it('parses existing aggregate code into collection + stages', async () => {
      const { c } = setup();
      await seed(c, { code: "db.collection('users').aggregate([{ $match: { a: 1 } }])" });
      expect(c.api.collectionName.value).toBe('users');
      expect(c.api.stages.value.length).toBeGreaterThan(0);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      c.dispose();
    });

    it('guesses the collection from a non-aggregate code snippet via regex', async () => {
      const { c } = setup();
      await seed(c, { code: 'db.orders.find({})' });
      expect(c.api.collectionName.value).toBe('orders');
      c.dispose();
    });

    it('falls through to the first schema when there is no default and code is empty', async () => {
      const { c } = setup();
      await seed(c, { code: '', defaultCollection: undefined, dbSchemas: SCHEMAS_USERS_ORDERS });
      expect(c.api.collectionName.value).toBe('users');
      c.dispose();
    });

    it('leaves the collection empty when nothing resolves it', async () => {
      const { c } = setup();
      await seed(c, { code: '', defaultCollection: undefined, dbSchemas: [] });
      expect(c.api.collectionName.value).toBe('');
      c.dispose();
    });

    /**
     * Coming back from the code editor: the saved stages are what the builder last held, the code
     * is what the user left in the editor. The code wins when it was edited after the stages were
     * saved, so a pipeline edited as code is not thrown away on the way back in.
     */
    it('seeds from the code when it was edited after the stages were saved', async () => {
      const { c } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'users',
        initialBuilderStages: [mkStage('$match', '{ a: 1 }')],
        code: "db.collection('users').aggregate([{ $match: { a: 2 } }, { $limit: 5 }])"
      });
      expect(c.api.stages.value.map((s) => s.operator)).toEqual(['$match', '$limit']);
      expect(c.api.stages.value[0]!.body).toContain('a: 2');
      c.dispose();
    });

    it('keeps the saved stages, skipped and collapsed ones included, while they match the code', async () => {
      const saved = [
        mkStage('$match', '{ a: 1 }', { collapsed: true }),
        mkStage('$limit', '10', { enabled: false })
      ];
      const { c } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'users',
        initialBuilderStages: saved,
        // Formatted differently from what the builder generates, and without the skipped stage.
        code: 'db.collection("users").aggregate([\n  {\n    $match: {\n      a: 1\n    }\n  }\n])'
      });
      expect(c.api.stages.value.map((s) => s.id)).toEqual(saved.map((s) => s.id));
      expect(c.api.stages.value[0]!.collapsed).toBe(true);
      expect(c.api.stages.value[1]!.enabled).toBe(false);
      c.dispose();
    });

    it('keeps the saved stages when the code is not a pipeline at all', async () => {
      const saved = [mkStage('$match', '{ a: 1 }')];
      const { c } = setup();
      await seed(c, { initialBuilderStages: saved, code: 'db.users.countDocuments({})' });
      expect(c.api.stages.value.map((s) => s.id)).toEqual([saved[0]!.id]);
      c.dispose();
    });

    it('is one-shot — a dbSchemas that arrives after the latch never re-seeds', async () => {
      const { c } = setup();
      await seed(c, { code: '', defaultCollection: undefined, dbSchemas: [] });
      expect(c.api.collectionName.value).toBe('');
      // Late arrival: push schemas and call seed again — the latch bails.
      c.api.setDbSchemas(SCHEMAS_USERS_ORDERS);
      await c.api.seed();
      expect(c.api.collectionName.value).toBe('');
      c.dispose();
    });
  });

  /**
   * Code editor → builder → edit. The builder owns the collection name and the pipeline array. An
   * edit keeps everything else, and code the builder cannot read is named before an edit replaces
   * it. The formatter here is the real one, so the chain cases see the shape Prettier gives them.
   */
  describe('the code the builder does not own', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Seed from `code`, change the first stage's body, and return what the sync wrote. */
    async function editOnce(
      inputs: Parameters<typeof seed>[1],
      edit: (c: ReturnType<typeof setup>['c']) => void = (c) =>
        c.api.onUpdateStage(c.api.stages.value[0]!.id, { body: '{ a: 2 }' })
    ): Promise<string> {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      await seed(c, inputs);
      edit(c);
      await vi.advanceTimersByTimeAsync(300);
      c.dispose();
      expect(onChange).toHaveBeenCalledTimes(1);
      return onChange.mock.calls[0]![0] as string;
    }

    it('keeps an options argument through a builder edit', async () => {
      const written = await editOnce({
        code: "db.collection('users').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true })"
      });
      expect(written).toBe(
        "db.collection('users').aggregate([\n  { $match: { a: 2 } }\n], { allowDiskUse: true })"
      );
    });

    it('keeps a .toArray() chain through a builder edit', async () => {
      const written = await editOnce({
        code: "db.collection('users').aggregate([{ $match: { a: 1 } }]).toArray()"
      });
      expect(written).toBe(
        "db.collection('users').aggregate([\n  { $match: { a: 2 } }\n]).toArray()"
      );
    });

    it('keeps a statement before the call through a builder edit', async () => {
      const written = await editOnce({
        code: "const since = new Date('2024-01-01');\ndb.collection('users').aggregate([{ $match: { at: { $gt: since } } }]);"
      });
      expect(written).toBe(
        "const since = new Date('2024-01-01');\ndb.collection('users').aggregate([\n  { $match: { a: 2 } }\n]);"
      );
    });

    it('changes only the collection name when an options argument is there', async () => {
      const written = await editOnce(
        {
          code: "db.collection('users').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true })"
        },
        (c) => c.api.onCollectionChange('orders')
      );
      expect(written).toBe(
        "db.collection('orders').aggregate([\n  { $match: { a: 1 } }\n], { allowDiskUse: true })"
      );
    });

    it('restores its own formatted output as its saved stages, and keeps the option', async () => {
      // Round one: the code editor → the builder, an edit, and the switch back, which formats.
      const first = setup();
      const onChange = vi.fn();
      first.c.api.setOnChange(onChange);
      await seed(first.c, {
        code: "db.collection('users').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true })"
      });
      first.c.api.onAddStage('$limit');
      first.c.dispose();
      const saved = (
        first.setBuilderState.mock.calls.at(-1)![0] as { builderStages: BuilderStage[] }
      ).builderStages;
      const { formatCode } = await import('@renderer/editor/formatCode');
      const formatted = await formatCode(onChange.mock.calls.at(-1)![0] as string);
      expect(formatted).toContain('allowDiskUse');

      // Round two: back to the builder. The saved stages still describe the code, so they win
      // and nothing is written back. Then an edit keeps the option.
      const second = setup();
      const onChangeAgain = vi.fn();
      second.c.api.setOnChange(onChangeAgain);
      await seed(second.c, {
        code: formatted,
        initialBuilderStages: saved,
        initialBuilderCollectionName: 'users'
      });
      expect(second.c.api.stages.value.map((s) => s.id)).toEqual(saved.map((s) => s.id));
      expect(second.c.api.unreadableCode.value).toBeNull();
      await vi.advanceTimersByTimeAsync(2000);
      expect(onChangeAgain).not.toHaveBeenCalled();
      expect(second.setBuilderState).not.toHaveBeenCalled();

      second.c.api.onRemoveStage(saved[1]!.id);
      await vi.advanceTimersByTimeAsync(300);
      expect(onChangeAgain.mock.calls.at(-1)![0]).toContain('{ allowDiskUse: true }');
      second.c.dispose();
    });

    it('names code it cannot read until the first edit replaces it', async () => {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      await seed(c, { code: 'db.users.countDocuments({ status: "open" })' });
      expect(c.api.unreadableCode.value).toBe('db.users.countDocuments({ status: "open" })');
      // The seed itself writes nothing, so the notice stays.
      await vi.advanceTimersByTimeAsync(1000);
      expect(onChange).not.toHaveBeenCalled();
      expect(c.api.unreadableCode.value).not.toBeNull();

      c.api.onAddStage('$match');
      await vi.advanceTimersByTimeAsync(299);
      expect(c.api.unreadableCode.value).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(c.api.unreadableCode.value).toBeNull();
      c.dispose();
    });

    it('names code it cannot read when the saved stages seed, and the flush drops the notice', async () => {
      const saved = [mkStage('$match', '{ a: 1 }')];
      const { c } = setup();
      await seed(c, { initialBuilderStages: saved, code: 'db.users.countDocuments({})' });
      expect(c.api.stages.value.map((s) => s.id)).toEqual([saved[0]!.id]);
      expect(c.api.unreadableCode.value).toBe('db.users.countDocuments({})');
      c.api.onAddStage('$limit');
      c.api.flush();
      expect(c.api.unreadableCode.value).toBeNull();
      c.dispose();
    });

    // Every collection tab opens with a find(), so the builder reads it as its stages, with no
    // notice, and the tab's code stays a find() until the first edit.
    it('opens a find() chain as its stages, with no notice, and writes nothing until an edit', async () => {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      await seed(c, { code: 'db.users.find({ status: "open" }).sort({ _id: -1 }).limit(100)' });
      expect(c.api.unreadableCode.value).toBeNull();
      expect(c.api.collectionName.value).toBe('users');
      expect(c.api.stages.value.map((s) => s.operator)).toEqual(['$match', '$sort', '$limit']);
      await vi.advanceTimersByTimeAsync(1000);
      expect(onChange).not.toHaveBeenCalled();
      c.api.onAddStage('$project');
      await vi.advanceTimersByTimeAsync(300);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(String(onChange.mock.calls[0]![0])).toContain('.aggregate(');
      c.dispose();
    });

    it('names a pipeline whose array holds what the builder cannot', async () => {
      // A variable in the array has no place in the builder, so an edit would delete it.
      const code = "db.collection('users').aggregate([\n  paidOnly,\n  { $limit: 5 }\n])";
      const { c } = setup();
      await seed(c, { code });
      expect(c.api.unreadableCode.value).toBe(code);
      expect(c.api.collectionName.value).toBe('users');
      c.dispose();
    });

    it('opens a pipeline with a comment between its stages, and an edit keeps the comment', async () => {
      const code =
        "db.collection('users').aggregate([\n  // paid only\n  { $match: { paid: true } }\n])";
      const { c } = setup();
      await seed(c, { code });
      expect(c.api.unreadableCode.value).toBeNull();
      expect(c.api.stages.value[0]!.body).toBe('// paid only\n{ paid: true }');
      c.api.onAddStage('$limit');
      expect(c.api.generatedCode.value).toContain('  // paid only\n  { $match: { paid: true } },');
      c.dispose();
    });

    it('names nothing for a pipeline it can read, or for no code', async () => {
      for (const code of ["db.collection('users').aggregate([{ $limit: 5 }]).toArray()", '']) {
        const { c } = setup();
        await seed(c, { code, defaultCollection: 'users' });
        expect(c.api.unreadableCode.value, code).toBeNull();
        c.dispose();
      }
    });
  });

  describe('addStage', () => {
    it("returns the new stage's id, for the view to focus its editor", () => {
      const { c } = setup();
      const id = c.api.onAddStage('$match');
      expect(c.api.stages.value.map((s) => s.id)).toEqual([id]);
      c.dispose();
    });

    it('adds a stage with the correct operator', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[0]!.enabled).toBe(true);
      expect(c.api.stages.value[0]!.collapsed).toBe(false);
      c.dispose();
    });

    it('appends stages at the end', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      expect(c.api.stages.value).toHaveLength(2);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$group');
      c.dispose();
    });

    it('uses the template from stage definitions', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      expect(c.api.stages.value[0]!.body).toBe('{\n  \n}');
      c.dispose();
    });

    it('falls back to {} for unknown operators', () => {
      const { c } = setup();
      c.api.onAddStage('$unknownStage');
      expect(c.api.stages.value[0]!.body).toBe('{}');
      c.dispose();
    });
  });

  describe('addStageAt', () => {
    it('inserts a stage at the specified index', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$sort');
      c.api.onAddStageAt('$limit', 1);
      expect(c.api.stages.value).toHaveLength(3);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$limit');
      expect(c.api.stages.value[2]!.operator).toBe('$sort');
      c.dispose();
    });

    it('inserts at the beginning when index is 0', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStageAt('$sort', 0);
      expect(c.api.stages.value[0]!.operator).toBe('$sort');
      expect(c.api.stages.value[1]!.operator).toBe('$match');
      c.dispose();
    });
  });

  describe('removeStage', () => {
    it('removes the stage by id', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToRemove = c.api.stages.value[0]!.id;
      c.api.onRemoveStage(idToRemove);
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      c.dispose();
    });

    it('does nothing for a non-existent id', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onRemoveStage('nonexistent');
      expect(c.api.stages.value).toHaveLength(1);
      c.dispose();
    });
  });

  describe('duplicateStage', () => {
    it('duplicates the stage right after the original', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToDuplicate = c.api.stages.value[0]!.id;
      c.api.onDuplicateStage(idToDuplicate);
      expect(c.api.stages.value).toHaveLength(3);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$match');
      expect(c.api.stages.value[2]!.operator).toBe('$group');
      c.dispose();
    });

    it('gives the duplicate a new unique id', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const originalId = c.api.stages.value[0]!.id;
      c.api.onDuplicateStage(originalId);
      expect(c.api.stages.value[1]!.id).not.toBe(originalId);
      c.dispose();
    });

    it('copies the body of the original stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const original = c.api.stages.value[0]!;
      c.api.onUpdateStage(original.id, { body: '{ status: "active" }' });
      c.api.onDuplicateStage(original.id);
      expect(c.api.stages.value[1]!.body).toBe('{ status: "active" }');
      c.dispose();
    });

    it('does nothing for a non-existent id', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onDuplicateStage('nonexistent');
      expect(c.api.stages.value).toHaveLength(1);
      c.dispose();
    });
  });

  describe('moveStage', () => {
    it('moves a stage up', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      const idToMove = c.api.stages.value[1]!.id;
      c.api.onMoveStage(idToMove, 'up');
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      expect(c.api.stages.value[1]!.operator).toBe('$match');
      expect(c.api.stages.value[2]!.operator).toBe('$sort');
      c.dispose();
    });

    it('moves a stage down', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      const idToMove = c.api.stages.value[1]!.id;
      c.api.onMoveStage(idToMove, 'down');
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$sort');
      expect(c.api.stages.value[2]!.operator).toBe('$group');
      c.dispose();
    });

    it('does nothing when moving the first stage up', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToMove = c.api.stages.value[0]!.id;
      c.api.onMoveStage(idToMove, 'up');
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$group');
      c.dispose();
    });

    it('does nothing when moving the last stage down', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToMove = c.api.stages.value[1]!.id;
      c.api.onMoveStage(idToMove, 'down');
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$group');
      c.dispose();
    });
  });

  describe('updateStage', () => {
    it('updates the body of a stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ age: { $gt: 21 } }' });
      expect(c.api.stages.value[0]!.body).toBe('{ age: { $gt: 21 } }');
      c.dispose();
    });

    it('toggles the enabled flag', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { enabled: false });
      expect(c.api.stages.value[0]!.enabled).toBe(false);
      c.dispose();
    });

    it('updates collapsed state', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { collapsed: true });
      expect(c.api.stages.value[0]!.collapsed).toBe(true);
      c.dispose();
    });

    it('updates the operator', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { operator: '$sort' });
      expect(c.api.stages.value[0]!.operator).toBe('$sort');
      c.dispose();
    });
  });

  describe('bulk actions', () => {
    it('collapseAll collapses every stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onCollapseAll();
      expect(c.api.stages.value.every((s: PipelineStage) => s.collapsed)).toBe(true);
      c.dispose();
    });

    it('expandAll expands every stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onCollapseAll();
      c.api.onExpandAll();
      expect(c.api.stages.value.every((s: PipelineStage) => !s.collapsed)).toBe(true);
      c.dispose();
    });

    it('disableAll disables every stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onDisableAll();
      expect(c.api.stages.value.every((s: PipelineStage) => !s.enabled)).toBe(true);
      expect(c.api.enabledCount.value).toBe(0);
      c.dispose();
    });

    it('enableAll enables every stage', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onDisableAll();
      c.api.onEnableAll();
      expect(c.api.stages.value.every((s: PipelineStage) => s.enabled)).toBe(true);
      expect(c.api.enabledCount.value).toBe(2);
      c.dispose();
    });

    it('clearAll removes all stages and clears preview results', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onClearAll();
      expect(c.api.stages.value).toHaveLength(0);
      expect(c.api.enabledCount.value).toBe(0);
      expect(c.api.previewResults.value).toEqual({});
      c.dispose();
    });
  });

  describe('undo / redo', () => {
    it('can undo an add-stage action', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.canUndo.value).toBe(true);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(0);
      expect(c.api.canUndo.value).toBe(false);
      c.dispose();
    });

    it('can redo after undoing', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.undo();
      expect(c.api.canRedo.value).toBe(true);
      c.api.redo();
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      c.dispose();
    });

    it('clears redo stack after a new action', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.undo();
      expect(c.api.canRedo.value).toBe(true);
      c.api.onAddStage('$group');
      expect(c.api.canRedo.value).toBe(false);
      c.dispose();
    });

    it('clears the redo stack after a body edit, so redo cannot write over it', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$sort');
      c.api.undo();
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ status: "open" }' });
      expect(c.api.canRedo.value).toBe(false);
      c.api.redo();
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.stages.value[0]!.body).toBe('{ status: "open" }');
      c.dispose();
    });

    it('can undo a remove-stage action', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToRemove = c.api.stages.value[0]!.id;
      c.api.onRemoveStage(idToRemove);
      expect(c.api.stages.value).toHaveLength(1);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(2);
      c.dispose();
    });

    it('can undo a move-stage action', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const idToMove = c.api.stages.value[1]!.id;
      c.api.onMoveStage(idToMove, 'up');
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      c.api.undo();
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      c.dispose();
    });

    it('can undo a duplicate action', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onDuplicateStage(c.api.stages.value[0]!.id);
      expect(c.api.stages.value).toHaveLength(2);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(1);
      c.dispose();
    });

    it('can undo clearAll', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onClearAll();
      expect(c.api.stages.value).toHaveLength(0);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(2);
      c.dispose();
    });

    it('undo does nothing when history is empty', () => {
      const { c } = setup();
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(0);
      c.dispose();
    });

    it('redo does nothing when future is empty', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.redo();
      expect(c.api.stages.value).toHaveLength(1);
      c.dispose();
    });

    it('supports multiple sequential undos', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(2);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(1);
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(0);
      c.dispose();
    });

    it('can undo enableAll / disableAll', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onDisableAll();
      expect(c.api.enabledCount.value).toBe(0);
      c.api.undo();
      expect(c.api.enabledCount.value).toBe(2);
      c.dispose();
    });

    it('caps history at 50 entries', () => {
      const { c } = setup();
      for (let i = 0; i < 60; i++) c.api.onAddStage('$match');
      // 60 pushes, capped at 50 undos available.
      let undos = 0;
      while (c.api.canUndo.value) {
        c.api.undo();
        undos++;
        if (undos > 100) break;
      }
      expect(undos).toBe(50);
      c.dispose();
    });
  });

  describe('collection', () => {
    it('changes the collection name', () => {
      const { c } = setup();
      c.api.onCollectionChange('products');
      expect(c.api.collectionName.value).toBe('products');
      c.dispose();
    });

    it('updates generatedCode when collection changes', () => {
      const { c } = setup();
      c.api.onCollectionChange('products');
      expect(c.api.generatedCode.value).toContain("'products'");
      c.dispose();
    });

    it('computes collectionOptions from dbSchemas', () => {
      const { c } = setup();
      c.api.setDbSchemas(SCHEMAS_USERS_ORDERS);
      expect(c.api.collectionOptions.value).toEqual([
        { value: 'users', label: 'users' },
        { value: 'orders', label: 'orders' }
      ]);
      c.dispose();
    });

    it('adds the current collection to options if not in dbSchemas', () => {
      const { c } = setup();
      c.api.setDbSchemas([]);
      c.api.onCollectionChange('custom');
      expect(c.api.collectionOptions.value).toEqual([{ value: 'custom', label: 'custom' }]);
      c.dispose();
    });
  });

  describe('toggles', () => {
    it('toggles the code panel', () => {
      const { c } = setup();
      c.api.onCodePanelToggle();
      expect(c.api.showCodePanel.value).toBe(true);
      c.api.onCodePanelToggle();
      expect(c.api.showCodePanel.value).toBe(false);
      c.dispose();
    });

    it('toggles autoPreview', () => {
      const { c } = setup();
      expect(c.api.autoPreview.value).toBe(false);
      c.api.onAutoPreviewToggle();
      expect(c.api.autoPreview.value).toBe(true);
      c.api.onAutoPreviewToggle();
      expect(c.api.autoPreview.value).toBe(false);
      c.dispose();
    });

    it('toggles sampleLimit', () => {
      const { c } = setup();
      expect(c.api.sampleLimit.value).toBe(true);
      c.api.onSampleLimitToggle();
      expect(c.api.sampleLimit.value).toBe(false);
      c.api.onSampleLimitToggle();
      expect(c.api.sampleLimit.value).toBe(true);
      c.dispose();
    });
  });

  describe('stage search', () => {
    it('returns null matchingStageIds when search is empty', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      expect(c.api.matchingStageIds.value).toBeNull();
      c.dispose();
    });

    it('filters stages by operator name', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      c.api.onStageSearchChange('match');
      expect(c.api.matchingStageIds.value).not.toBeNull();
      expect(c.api.matchingStageIds.value!.size).toBe(1);
      expect(c.api.matchingStageIds.value!.has(c.api.stages.value[0]!.id)).toBe(true);
      c.dispose();
    });

    it('filters stages by body content', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ status: "active" }' });
      c.api.onStageSearchChange('active');
      expect(c.api.matchingStageIds.value!.size).toBe(1);
      expect(c.api.matchingStageIds.value!.has(id)).toBe(true);
      c.dispose();
    });

    it('is case insensitive', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onStageSearchChange('MATCH');
      expect(c.api.matchingStageIds.value!.size).toBe(1);
      c.dispose();
    });

    it('returns empty set when nothing matches', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onStageSearchChange('zzzzz');
      expect(c.api.matchingStageIds.value!.size).toBe(0);
      c.dispose();
    });

    it('clears filter when search is cleared', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onStageSearchChange('match');
      expect(c.api.matchingStageIds.value).not.toBeNull();
      c.api.onStageSearchChange('');
      expect(c.api.matchingStageIds.value).toBeNull();
      c.dispose();
    });

    it('treats a whitespace-only search as no filter (matchingStageIds stays null)', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onStageSearchChange(' ');
      expect(c.api.stageSearch.value).toBe(' ');
      expect(c.api.matchingStageIds.value).toBeNull();
      c.dispose();
    });
  });

  describe('derived values', () => {
    it('enabledCount counts only enabled stages', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      expect(c.api.enabledCount.value).toBe(3);
      const id = c.api.stages.value[1]!.id;
      c.api.onUpdateStage(id, { enabled: false });
      expect(c.api.enabledCount.value).toBe(2);
      c.dispose();
    });

    it('stageIds is in sync with stages', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      expect(c.api.stageIds.value).toEqual(c.api.stages.value.map((s: PipelineStage) => s.id));
      c.dispose();
    });

    it('generatedCode includes enabled stages only', async () => {
      const { c } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'orders',
        initialBuilderStages: [mkStage('$match')]
      });
      c.api.onAddStage('$group');
      const groupId = c.api.stages.value[1]!.id;
      c.api.onUpdateStage(groupId, { enabled: false });
      expect(c.api.generatedCode.value).toContain('$match');
      expect(c.api.generatedCode.value).not.toContain('$group');
      c.dispose();
    });

    it('hasDestructiveStages detects $out', () => {
      const { c } = setup();
      c.api.onAddStage('$out');
      expect(c.api.hasDestructiveStages.value).toBe(true);
      c.dispose();
    });

    it('hasDestructiveStages detects $merge', () => {
      const { c } = setup();
      c.api.onAddStage('$merge');
      expect(c.api.hasDestructiveStages.value).toBe(true);
      c.dispose();
    });

    it('hasDestructiveStages is false for safe operators', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      expect(c.api.hasDestructiveStages.value).toBe(false);
      c.dispose();
    });

    it('hasDestructiveStages ignores disabled destructive stages', () => {
      const { c } = setup();
      c.api.onAddStage('$out');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { enabled: false });
      expect(c.api.hasDestructiveStages.value).toBe(false);
      c.dispose();
    });
  });

  describe('applyTemplate', () => {
    it('replaces stages with template stages', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onApplyTemplate([
        { operator: '$group', body: '{ _id: "$status" }' },
        { operator: '$sort', body: '{ count: -1 }' }
      ]);
      expect(c.api.stages.value).toHaveLength(2);
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      expect(c.api.stages.value[0]!.body).toBe('{ _id: "$status" }');
      expect(c.api.stages.value[1]!.operator).toBe('$sort');
      expect(c.api.stages.value[1]!.body).toBe('{ count: -1 }');
      c.dispose();
    });

    it('gives each template stage a unique id', () => {
      const { c } = setup();
      c.api.onApplyTemplate([
        { operator: '$group', body: '{}' },
        { operator: '$sort', body: '{}' }
      ]);
      expect(c.api.stages.value[0]!.id).not.toBe(c.api.stages.value[1]!.id);
      c.dispose();
    });

    it('is undoable', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onApplyTemplate([{ operator: '$group', body: '{}' }]);
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      c.api.undo();
      expect(c.api.stages.value).toHaveLength(1);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      c.dispose();
    });
  });

  describe('drag end', () => {
    it('reorders stages on drag', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      const activeId = c.api.stages.value[0]!.id;
      const overId = c.api.stages.value[2]!.id;
      c.api.onDragEnd({ active: { id: activeId }, over: { id: overId } } as never);
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      expect(c.api.stages.value[1]!.operator).toBe('$sort');
      expect(c.api.stages.value[2]!.operator).toBe('$match');
      c.dispose();
    });

    it('does nothing when dropped on itself', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const id = c.api.stages.value[0]!.id;
      c.api.onDragEnd({ active: { id }, over: { id } } as never);
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      expect(c.api.stages.value[1]!.operator).toBe('$group');
      c.dispose();
    });

    it('does nothing when over is null', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onDragEnd({ active: { id: c.api.stages.value[0]!.id }, over: null } as never);
      expect(c.api.stages.value).toHaveLength(1);
      c.dispose();
    });

    it('is undoable', () => {
      const { c } = setup();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const activeId = c.api.stages.value[0]!.id;
      const overId = c.api.stages.value[1]!.id;
      c.api.onDragEnd({ active: { id: activeId }, over: { id: overId } } as never);
      expect(c.api.stages.value[0]!.operator).toBe('$group');
      c.api.undo();
      expect(c.api.stages.value[0]!.operator).toBe('$match');
      c.dispose();
    });
  });

  describe('schema and field paths', () => {
    it('derives field paths from the selected schema', () => {
      const { c } = setup();
      c.api.setDbSchemas(SCHEMA_USERS_NESTED);
      c.api.onCollectionChange('users');
      expect(c.api.fieldPaths.value).toContain('name');
      expect(c.api.fieldPaths.value).toContain('address');
      expect(c.api.fieldPaths.value).toContain('address.city');
      expect(c.api.fieldPaths.value).toContain('address.zip');
      c.dispose();
    });

    it('returns empty fieldPaths when no schema matches', () => {
      const { c } = setup();
      c.api.setDbSchemas([]);
      expect(c.api.fieldPaths.value).toEqual([]);
      c.dispose();
    });

    it('derives indexedFields from schema indexes', () => {
      const { c } = setup();
      c.api.setDbSchemas(SCHEMA_USERS_INDEXED);
      c.api.onCollectionChange('users');
      expect(c.api.indexedFields.value).toBeDefined();
      expect(c.api.indexedFields.value!.has('email')).toBe(true);
      c.dispose();
    });

    it('returns undefined indexedFields when no indexes', () => {
      const { c } = setup();
      c.api.setDbSchemas(SCHEMA_USERS_NO_INDEX);
      c.api.onCollectionChange('users');
      expect(c.api.indexedFields.value).toBeUndefined();
      c.dispose();
    });

    it('derives collectionIndexes from schema', () => {
      const { c } = setup();
      c.api.setDbSchemas(SCHEMA_USERS_INDEXED);
      c.api.onCollectionChange('users');
      expect(c.api.collectionIndexes.value).toEqual([{ name: 'email_1', keys: { email: 1 } }]);
      c.dispose();
    });
  });

  describe('onCopyCode', () => {
    it('copies the generated code, formatted, to the clipboard and toasts', async () => {
      const { c, writeText, toast } = setup();
      c.api.onCollectionChange('orders');
      await c.api.onCopyCode();
      expect(writeText).toHaveBeenCalledWith(`formatted(${c.api.generatedCode.value})`);
      expect(toast.success).toHaveBeenCalledWith('Code copied to clipboard');
      c.dispose();
    });

    it('copies a pipeline the formatter cannot read as it was typed', async () => {
      const { c, writeText, format } = setup();
      format.mockRejectedValueOnce(new Error('Unexpected token'));
      c.api.onCollectionChange('orders');
      await c.api.onCopyCode();
      expect(writeText).toHaveBeenCalledWith(c.api.generatedCode.value);
      c.dispose();
    });

    it('reports a rejected clipboard write instead of claiming the copy', async () => {
      const { c, writeText, toast } = setup();
      writeText.mockRejectedValueOnce(new Error('denied'));
      c.api.onCollectionChange('orders');
      await c.api.onCopyCode();
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
      c.dispose();
    });
  });

  /**
   * `generatePipelineCode` writes each body as it was typed inside a one-line wrapper, so a
   * multi-line `$group` would sit at column 2 in the panel. The panel shows the code the way the
   * switch to code formats it, and nothing it shows is written back.
   */
  describe('the code panel', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows the generated code formatted, without writing it to the tab', async () => {
      const { c, format } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      await seed(c, {
        initialBuilderCollectionName: 'orders',
        initialBuilderStages: [mkStage('$match', '{ a: 1 }')]
      });
      c.api.onAddStage('$group');
      await vi.advanceTimersByTimeAsync(1000);
      onChange.mockClear();
      // Closed, the panel costs nothing.
      expect(format).not.toHaveBeenCalled();
      expect(c.api.codePanelCode.value).toBe(c.api.generatedCode.value);

      c.api.onCodePanelToggle();
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.codePanelCode.value).toBe(`formatted(${c.api.generatedCode.value})`);
      // Display only: the tab's code is still the generated code.
      await vi.advanceTimersByTimeAsync(1000);
      expect(onChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('formats again 300ms after an edit, and shows the last copy until then', async () => {
      const { c, format } = setup();
      c.api.onCodePanelToggle();
      c.api.onAddStage('$match');
      await vi.advanceTimersByTimeAsync(300);
      await vi.advanceTimersByTimeAsync(0);
      const before = c.api.codePanelCode.value;
      expect(before).toBe(`formatted(${c.api.generatedCode.value})`);
      format.mockClear();

      c.api.onUpdateStage(c.api.stages.value[0]!.id, { body: '{ a: 1 }' });
      c.api.onUpdateStage(c.api.stages.value[0]!.id, { body: '{ a: 12 }' });
      await vi.advanceTimersByTimeAsync(299);
      // The panel keeps the formatted copy rather than flashing to the raw code.
      expect(c.api.codePanelCode.value).toBe(before);
      expect(format).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(format).toHaveBeenCalledTimes(1);
      expect(c.api.codePanelCode.value).toBe(`formatted(${c.api.generatedCode.value})`);
      expect(c.api.codePanelCode.value).toContain('a: 12');
      c.dispose();
    });

    it('shows a body the formatter cannot read as it was typed', async () => {
      const { c, format } = setup();
      c.api.onAddStage('$match');
      format.mockRejectedValue(new Error('Unexpected token'));
      c.api.onCodePanelToggle();
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.codePanelCode.value).toBe(c.api.generatedCode.value);
      format.mockReset();
      c.dispose();
    });

    it('drops an answer that lands after the panel closed', async () => {
      const { c, format } = setup();
      c.api.onAddStage('$match');
      let release: (code: string) => void = () => {};
      format.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
      c.api.onCodePanelToggle();
      c.api.onCodePanelToggle();
      release('stale');
      await vi.advanceTimersByTimeAsync(0);
      expect(c.api.codePanelCode.value).toBe(c.api.generatedCode.value);
      c.dispose();
    });

    it('copies what the panel shows, and formats an edit newer than the panel', async () => {
      const { c, format, writeText } = setup();
      c.api.onCodePanelToggle();
      c.api.onAddStage('$match');
      await vi.advanceTimersByTimeAsync(300);
      await vi.advanceTimersByTimeAsync(0);
      format.mockClear();

      await c.api.onCopyCode();
      expect(writeText).toHaveBeenLastCalledWith(c.api.codePanelCode.value);
      // The panel's copy was current, so Copy did not format again.
      expect(format).not.toHaveBeenCalled();

      c.api.onUpdateStage(c.api.stages.value[0]!.id, { body: '{ b: 2 }' });
      await c.api.onCopyCode();
      expect(writeText).toHaveBeenLastCalledWith(`formatted(${c.api.generatedCode.value})`);
      expect(writeText.mock.lastCall![0]).toContain('b: 2');
      c.dispose();
    });
  });

  describe('flush', () => {
    it('writes an edit the 300ms sync still holds, once, without waiting for dispose', async () => {
      vi.useFakeTimers();
      try {
        const { c } = setup();
        const onChange = vi.fn();
        c.api.setOnChange(onChange);
        c.api.setInitialBuilderStages([mkStage('$match')]);
        await c.api.seed();
        vi.advanceTimersByTime(1000);
        onChange.mockClear();

        c.api.onAddStage('$sort');
        c.api.flush();
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0]![0]).toContain('$sort');

        // Neither the debounce nor the dispose writes it a second time.
        vi.advanceTimersByTime(1000);
        c.dispose();
        expect(onChange).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('writes nothing while the seed is still parsing the code', async () => {
      const { c, setBuilderState } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setCode('db.orders.find({ status: "open" })');
      const seeding = c.api.seed();
      // A switch to the code editor during the parse. The builder still holds its empty start,
      // which is not an edit; writing it would replace the tab's query with `aggregate([])`.
      c.api.flush();
      expect(onChange).not.toHaveBeenCalled();
      expect(setBuilderState).not.toHaveBeenCalled();
      await seeding;
      c.api.flush();
      expect(onChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('writes nothing when the builder closes while the seed is still parsing', async () => {
      const { c, setBuilderState } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setCode('db.orders.find({ status: "open" })');
      const seeding = c.api.seed();
      c.dispose();
      await seeding;
      expect(onChange).not.toHaveBeenCalled();
      expect(setBuilderState).not.toHaveBeenCalled();
    });
  });

  describe('write protection', () => {
    it('isWriteProtected is false without a connection', () => {
      const { c } = setup();
      c.api.onAddStage('$out');
      expect(c.api.isWriteProtected.value).toBe(false);
      c.dispose();
    });

    it('isWriteProtected is true for a destructive pipeline on a protected connection', () => {
      const { c } = setup();
      seedProtectedConnection(c.api);
      c.api.setDbName('prod');
      c.api.onAddStage('$out');
      expect(c.api.isWriteProtected.value).toBe(true);
      c.dispose();
    });

    it('exposes the connection server version', () => {
      const { c } = setup();
      expect(c.api.serverVersion.value).toBeUndefined();
      seedProtectedConnection(c.api);
      expect(c.api.serverVersion.value).toBe('7.0.0');
      c.dispose();
    });
  });

  describe('codePanelSize', () => {
    it('keeps the width a drag left for the next builder', () => {
      const first = setup();
      expect(first.c.api.codePanelSize.value).toBe(30);
      first.c.api.onCodePanelResize(42.26);
      expect(first.c.api.codePanelSize.value).toBe(42.3);
      expect(first.kv.set).toHaveBeenCalledWith('monghoul-agg-code-panel-size', '42.3');
      first.c.dispose();

      const next = setup({ 'monghoul-agg-code-panel-size': '42.3' });
      expect(next.c.api.codePanelSize.value).toBe(42.3);
      next.c.dispose();
    });

    it('holds the width inside the panel bounds, and reads a bad value as the default', () => {
      const { c, kv } = setup({ 'monghoul-agg-code-panel-size': 'wide' });
      expect(c.api.codePanelSize.value).toBe(30);
      c.api.onCodePanelResize(95);
      expect(c.api.codePanelSize.value).toBe(60);
      c.api.onCodePanelResize(60);
      expect(kv.set).toHaveBeenCalledTimes(1);
      c.dispose();
      const below = setup({ 'monghoul-agg-code-panel-size': '5' });
      expect(below.c.api.codePanelSize.value).toBe(30);
      below.c.dispose();
    });
  });

  describe('onEditAsCode', () => {
    it('switches to the code editor at the stage it came from', async () => {
      const { c, requestRevealOnMount, editorModeSwitch } = setup();
      await seed(c, {
        code: "db.collection('users').aggregate([{ $match: { a: 1 } }, { $facet: { x: [] } }])"
      });
      // A skipped stage above is not in the code, so it does not count.
      c.api.onAddStageAt('$limit', 0);
      c.api.onUpdateStage(c.api.stages.value[0]!.id, { enabled: false });
      const facet = c.api.stages.value[2]!;
      expect(facet.operator).toBe('$facet');

      c.api.onEditAsCode(facet.id);
      expect(editorModeSwitch).toHaveBeenCalledWith({ tabId: 'tab-1', mode: 'code' });
      const [tabId, locate] = requestRevealOnMount.mock.calls[0]!;
      expect(tabId).toBe('tab-1');
      // The locator reads the code the editor holds when it mounts, formatted or not.
      const code = c.api.generatedCode.value;
      expect(code.slice(locate(code)!)).toMatch(/^\{ \$facet:/);
      c.dispose();
    });

    it('opens the code editor as usual without a stage, or for a skipped one', async () => {
      const { c, requestRevealOnMount, editorModeSwitch } = setup();
      c.api.onAddStage('$facet');
      c.api.onUpdateStage(c.api.stages.value[0]!.id, { enabled: false });
      c.api.onEditAsCode();
      c.api.onEditAsCode(c.api.stages.value[0]!.id);
      expect(editorModeSwitch).toHaveBeenCalledTimes(2);
      expect(requestRevealOnMount).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  describe('openStageInNewTab', () => {
    /** A builder whose `tab.addQuery` is recorded, on a connection, a database and `orders`. */
    function openWorld() {
      const world = setup();
      const addQuery = vi.fn(async (vars: { code: string }) => ({ id: 'tab-new', ...vars }));
      (world.deps['trpc'] as { tab: Record<string, unknown> }).tab['addQuery'] = {
        mutate: addQuery
      };
      world.c.api.setConnectionId('conn-1');
      world.c.api.setDbName('shop');
      world.c.api.onCollectionChange('orders');
      const sent = () =>
        addQuery.mock.calls.map((call) => call[0] as unknown as Record<string, string>);
      return { ...world, addQuery, sent };
    }

    it('opens the enabled stages down to the stage in a new query tab beside this one', async () => {
      const { c, sent } = openWorld();
      c.api.onAddStage('$match');
      c.api.onAddStage('$sort');
      c.api.onAddStage('$group');
      c.api.onAddStage('$limit');
      c.api.onUpdateStage(c.api.stages.value[1]!.id, { enabled: false });

      await c.api.openStageInNewTab(2);

      expect(sent()).toHaveLength(1);
      expect(sent()[0]).toMatchObject({
        connectionId: 'conn-1',
        dbName: 'shop',
        title: 'orders to stage 3 ($group)',
        insertAfterTabId: 'tab-1'
      });
      // The disabled $sort and the $limit after the stage are left out.
      expect(sent()[0]!['code']).toContain('$match');
      expect(sent()[0]!['code']).toContain('$group');
      expect(sent()[0]!['code']).not.toContain('$sort');
      expect(sent()[0]!['code']).not.toContain('$limit');
      c.dispose();
    });

    it('opens a tab only with a connection and a database (each guard alone)', async () => {
      const { c, sent } = openWorld();
      c.api.onAddStage('$match');
      c.api.setDbName('');
      await c.api.openStageInNewTab(0);
      c.api.setDbName('shop');
      c.api.setConnectionId('');
      await c.api.openStageInNewTab(0);
      expect(sent()).toHaveLength(0);
      // With both, the same call opens the tab: the two refusals above were the guards.
      c.api.setConnectionId('conn-1');
      await c.api.openStageInNewTab(0);
      expect(sent()).toHaveLength(1);
      c.dispose();
    });

    it('opens nothing for a prefix with an enabled $out or $merge, which writes', async () => {
      const { c, sent } = openWorld();
      c.api.onAddStage('$match');
      c.api.onAddStage('$merge');
      await c.api.openStageInNewTab(1);
      expect(sent()).toHaveLength(0);
      // A disabled one is left out of the code, so the prefix reads only.
      c.api.onUpdateStage(c.api.stages.value[1]!.id, { enabled: false });
      await c.api.openStageInNewTab(1);
      expect(sent()).toHaveLength(1);
      c.dispose();
    });

    it('names the stage the code ends at when the stage itself is disabled', async () => {
      const { c, sent } = openWorld();
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onUpdateStage(c.api.stages.value[1]!.id, { enabled: false });
      await c.api.openStageInNewTab(1);
      expect(sent()[0]!['title']).toBe('orders to stage 1 ($match)');
      c.dispose();
    });

    it('keeps the options after the array that the tab runs with', async () => {
      const { c, sent } = openWorld();
      await seed(c, {
        code: "db.collection('orders').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true }).toArray()"
      });
      await c.api.openStageInNewTab(0);
      expect(sent()[0]!['code']).toContain('{ allowDiskUse: true }');
      // Only the options: the statements around the call are the tab's own.
      expect(sent()[0]!['code']).not.toContain('toArray');
      c.dispose();
    });
  });

  describe('runToStage', () => {
    it('stops the running preview from its row, through the footer cancel', async () => {
      const { c, executePreview, cancelTask } = setup();
      executePreview.mockImplementationOnce(() => new Promise<never>(() => {}));
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const operation = (id: string, tabId: string, kind: 'preview' | 'query') => ({
        type: 'operation:started' as const,
        payload: {
          operation: {
            id,
            kind,
            status: 'running' as const,
            progress: null,
            title: 'Preview on db',
            progressDescription: 'Running…',
            createdAt: new Date().toISOString(),
            tabId,
            cancellable: true
          }
        }
      });
      try {
        // Nothing runs: Stop does nothing.
        c.api.stopPreview();
        expect(cancelTask).not.toHaveBeenCalled();
        void c.api.runToStage(0);
        await vi.waitFor(() => expect(c.api.previewLoadingId.value).not.toBeNull());
        applyOperationEvent(operation('op-other-tab', 'tab-2', 'preview'), Date.now());
        applyOperationEvent(operation('op-query', 'tab-1', 'query'), Date.now());
        applyOperationEvent(operation('op-preview', 'tab-1', 'preview'), Date.now());
        c.api.stopPreview();
        expect(cancelTask.mock.calls).toEqual([[{ operationId: 'op-preview' }, expect.anything()]]);
      } finally {
        resetOperationsFeed();
        c.dispose();
      }
    });

    it('sends nothing for a tab whose profile is gone, and runs once it is there', async () => {
      const { c, executePreview, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      // The loaded profile list lacks `conn-1`: it was deleted.
      profilesQuery.setData(() => []);
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      expect(executePreview).not.toHaveBeenCalled();

      profilesQuery.setData(() => [{ id: 'conn-1', name: 'Local' }] as never);
      await c.api.runToStage(0);
      expect(executePreview).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    // A preview evaluates the pipeline, and a `$out` in it writes.
    it('sends nothing for a tab under review, shows the Run hint, and runs after it', async () => {
      const { c, executePreview, setPreviewResult, toast } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      publishReviewedTabs(new Set(['tab-1']));
      try {
        await c.api.runToStage(0);
        expect(executePreview).not.toHaveBeenCalled();
        expect(toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);
        expect(c.api.previewLoadingId.value).toBeNull();
      } finally {
        publishReviewedTabs(new Set());
      }
      await c.api.runToStage(0);
      expect(executePreview).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('runs a preview and stores the result keyed by target stage id', async () => {
      const { c, executePreview, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      await c.api.runToStage(0);
      expect(executePreview).toHaveBeenCalledTimes(1);
      expect(c.api.previewResults.value[id]!.success).toBe(true);
      expect(c.api.previewResults.value[id]!.data).toEqual([{ a: 1 }]);
      expect(c.api.previewLoadingId.value).toBeNull();
      c.dispose();
    });

    it('wraps a non-array result in an array', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: { total: 5 } });
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$count');
      const id = c.api.stages.value[0]!.id;
      await c.api.runToStage(0);
      expect(c.api.previewResults.value[id]!.data).toEqual([{ total: 5 }]);
      c.dispose();
    });

    it('stores an error (not a toast) when the preview rejects', async () => {
      const { c, toast, failPreview } = setup();
      failPreview('boom');
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      await c.api.runToStage(0);
      expect(c.api.previewResults.value[id]!.success).toBe(false);
      expect(c.api.previewResults.value[id]!.error).toBe('boom');
      expect(toast.error).not.toHaveBeenCalled();
      c.dispose();
    });

    it('does nothing without a connection id or db name', async () => {
      const { c, executePreview } = setup();
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      expect(executePreview).not.toHaveBeenCalled();
      c.dispose();
    });

    it('appends a $limit: 20 when sampleLimit is on and the last stage is not terminal', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      const arg = executePreview.mock.calls[0]![0] as { code: string; noLimit: boolean };
      expect(arg.code).toContain('$limit');
      expect(arg.code).toContain('20');
      expect(arg.noLimit).toBe(false);
      c.dispose();
    });

    it('omits the $limit and sets noLimit when sampleLimit is off', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onSampleLimitToggle(); // off
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      const arg = executePreview.mock.calls[0]![0] as { code: string; noLimit: boolean };
      expect(arg.code).not.toContain('$limit');
      expect(arg.noLimit).toBe(true);
      c.dispose();
    });

    it('confirms before a destructive preview on a write-protected connection, and aborts on cancel', async () => {
      const { c, confirm, executePreview } = setup();
      confirm.ask.mockResolvedValueOnce(false);
      seedProtectedConnection(c.api);
      c.api.setDbName('prod');
      c.api.onAddStage('$out');
      await c.api.runToStage(0);
      expect(confirm.ask).toHaveBeenCalledTimes(1);
      expect(executePreview).not.toHaveBeenCalled();
      c.dispose();
    });

    it('runs the destructive preview when the confirm is accepted, with the digest of its code', async () => {
      const { c, confirm, executePreview } = setup();
      seedProtectedConnection(c.api);
      c.api.setDbName('prod');
      c.api.onAddStage('$out');
      await c.api.runToStage(0);
      expect(confirm.ask).toHaveBeenCalledTimes(1);
      expect(executePreview).toHaveBeenCalledTimes(1);
      // The sidecar runs the pipeline under the confirm only for this code.
      const vars = executePreview.mock.calls[0]![0] as {
        code: string;
        confirmedWrite?: { digest: string };
      };
      expect(vars.confirmedWrite?.digest).toBe(
        await writeConfirmationDigest({
          connectionId: 'conn-1',
          configRevision: 1,
          database: 'prod',
          code: vars.code
        })
      );
      c.dispose();
    });

    it('does not confirm for a non-destructive pipeline even when write-protected', async () => {
      const { c, confirm, executePreview } = setup();
      seedProtectedConnection(c.api);
      c.api.setDbName('prod');
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      expect(confirm.ask).not.toHaveBeenCalled();
      expect(executePreview).toHaveBeenCalledTimes(1);
      expect(executePreview.mock.calls[0]![0]).not.toHaveProperty('confirmedWrite');
      c.dispose();
    });
  });

  describe('timers', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('calls onChange (pushed) after the 300ms debounce, once the seed latch has fired', async () => {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed(); // sync path — seeded=true, stateRevision moved
      vi.advanceTimersByTime(300); // flush the seed-triggered sync
      onChange.mockClear();

      c.api.onAddStage('$group');
      expect(onChange).not.toHaveBeenCalled();
      vi.advanceTimersByTime(300);
      expect(onChange).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('debounces multiple rapid changes into one sync', async () => {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      vi.advanceTimersByTime(300);
      onChange.mockClear();

      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      c.api.onAddStage('$limit');
      vi.advanceTimersByTime(300);
      expect(onChange).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('does not sync before the seed latch fires', () => {
      const { c } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.onAddStage('$match'); // no seed → gate closed
      vi.advanceTimersByTime(1000);
      expect(onChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('persists builder state after the 1000ms debounce, including collapsed flags', async () => {
      const { c, setBuilderState } = setup();
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      vi.advanceTimersByTime(1000); // flush the seed-triggered persist
      setBuilderState.mockClear();

      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { collapsed: true }); // does NOT change generatedCode
      vi.advanceTimersByTime(1000);
      expect(setBuilderState).toHaveBeenCalledTimes(1);
      const payload = setBuilderState.mock.calls[0]![0] as {
        id: string;
        builderStages: { collapsed: boolean }[];
        builderCollectionName: string;
      };
      expect(payload.id).toBe('tab-1');
      expect(payload.builderStages[0]!.collapsed).toBe(true);
      c.dispose();
    });

    it('one failed builder edit gives one toast though both lanes fail, and a remount none', async () => {
      const first = setup();
      first.c.api.setInitialBuilderStages([mkStage('$match')]);
      await first.c.api.seed();
      vi.advanceTimersByTime(1000);
      first.setBuilderState.mockRejectedValue(new Error('disk full'));
      // The code lane of the same tab fails too, as the query tab's onChange sends it.
      (first.deps['trpc'] as { tab: Record<string, unknown> }).tab['setCode'] = {
        mutate: vi.fn(async () => {
          throw new Error('disk full');
        })
      };
      const lanes = (first.deps['commands'] as { saveLanes(): SaveLanes }).saveLanes();
      lanes.submitCode('tab-1', 'db.x.aggregate([])');
      first.c.api.onUpdateStage(first.c.api.stages.value[0]!.id, { collapsed: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(first.toast.error).toHaveBeenCalledTimes(1);
      expect(first.toast.error).toHaveBeenCalledWith('Could not save the pipeline', {
        detail: 'disk full'
      });
      // The second failed edit is the same episode.
      first.c.api.onUpdateStage(first.c.api.stages.value[0]!.id, { collapsed: false });
      await vi.advanceTimersByTimeAsync(1000);
      expect(first.toast.error).toHaveBeenCalledTimes(1);
      first.c.dispose();

      // A builder that mounts again on the same lanes, during the episode, says nothing.
      const again = createTestController(aggregationBuilderController, {
        deps: first.deps as never,
        props: { tabId: 'tab-1' }
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(first.toast.error).toHaveBeenCalledTimes(1);
      again.dispose();
    });

    it('a failed save says why in a toast, once', async () => {
      const { c, setBuilderState, toast } = setup();
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      vi.advanceTimersByTime(1000);
      setBuilderState.mockClear();
      setBuilderState.mockRejectedValue(new Error('disk full'));

      c.api.onUpdateStage(c.api.stages.value[0]!.id, { collapsed: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith('Could not save the pipeline', {
        detail: 'disk full'
      });
      c.dispose();
    });

    /**
     * Switching to the code editor disposes this controller. Both writes still happen on dispose,
     * so an edit made less than 300ms before the switch reaches the code.
     */
    it('flushes a pending sync and persist on dispose, each exactly once', async () => {
      const { c, setBuilderState } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      vi.advanceTimersByTime(1000);
      onChange.mockClear();
      setBuilderState.mockClear();

      c.api.onAddStage('$group'); // schedules both timers
      c.dispose();
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]![0]).toContain('$group');
      expect(setBuilderState).toHaveBeenCalledTimes(1);
      const payload = setBuilderState.mock.calls[0]![0] as {
        builderStages: { operator: string }[];
      };
      expect(payload.builderStages.map((s) => s.operator)).toEqual(['$match', '$group']);

      vi.advanceTimersByTime(2000);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(setBuilderState).toHaveBeenCalledTimes(1);
    });

    it('does not create a tab record that is not cached', async () => {
      // `write` creates an absent entry. On a closed tab that would be an empty record that
      // stops the next reader fetching.
      const write = vi.spyOn(tabGetQuery, 'write');
      const { c } = setup();
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      c.api.onAddStage('$sort');
      vi.advanceTimersByTime(1000);
      c.api.onAddStage('$limit');
      c.dispose();
      expect(write).not.toHaveBeenCalled();
      write.mockRestore();
    });

    it('writes nothing on dispose when nothing is pending', async () => {
      const { c, setBuilderState } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      vi.advanceTimersByTime(1000);
      onChange.mockClear();
      setBuilderState.mockClear();

      c.dispose();
      expect(onChange).not.toHaveBeenCalled();
      expect(setBuilderState).not.toHaveBeenCalled();
    });

    /**
     * The persist effect must not write back the stages it just loaded, 1000ms after the seed.
     */
    it('does not persist the saved stages it restored as they were', async () => {
      const write = vi.spyOn(tabGetQuery, 'write').mockImplementation(() => {});
      const peek = vi
        .spyOn(tabGetQuery, 'peek')
        .mockReturnValue({ id: 'tab-1', type: 'query' } as never);
      const { c, setBuilderState } = setup();
      await seed(c, {
        initialBuilderCollectionName: 'users',
        initialBuilderStages: [mkStage('$match', '{ a: 1 }', { collapsed: true })],
        code: "db.collection('users').aggregate([\n  { $match: { a: 1 } }\n])"
      });
      await vi.advanceTimersByTimeAsync(2000);
      c.dispose();
      expect(setBuilderState).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();

      // The first edit after the seed still persists.
      const next = setup();
      await seed(next.c, {
        initialBuilderCollectionName: 'users',
        initialBuilderStages: [mkStage('$match')]
      });
      next.c.api.onAddStage('$sort');
      await vi.advanceTimersByTimeAsync(1000);
      expect(next.setBuilderState).toHaveBeenCalledTimes(1);
      next.c.dispose();
      expect(next.setBuilderState).toHaveBeenCalledTimes(1);
      write.mockRestore();
      peek.mockRestore();
    });

    /**
     * The parse arm's write is the one that is not redundant: it saves the stages the code
     * describes, so the next mount restores them with the synchronous check and skips the parse.
     */
    it('persists once the stages it read from the code', async () => {
      const { c, setBuilderState } = setup();
      await seed(c, { code: "db.collection('users').aggregate([{ $match: { a: 2 } }])" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(setBuilderState).toHaveBeenCalledTimes(1);
      const payload = setBuilderState.mock.calls[0]![0] as {
        builderStages: { operator: string }[];
        builderCollectionName: string;
      };
      expect(payload.builderCollectionName).toBe('users');
      expect(payload.builderStages.map((s) => s.operator)).toEqual(['$match']);
      await vi.advanceTimersByTimeAsync(2000);
      c.dispose();
      expect(setBuilderState).toHaveBeenCalledTimes(1);
    });

    it('persists a parse the builder closed on before the 1000ms persist', async () => {
      const { c, setBuilderState } = setup();
      await seed(c, { code: "db.collection('users').aggregate([{ $match: { a: 2 } }])" });
      c.dispose();
      expect(setBuilderState).toHaveBeenCalledTimes(1);
    });

    it('persists saved stages whose collection name came from the default collection', async () => {
      const { c, setBuilderState } = setup();
      await seed(c, { defaultCollection: 'orders', initialBuilderStages: [mkStage('$match')] });
      await vi.advanceTimersByTimeAsync(1000);
      expect(setBuilderState).toHaveBeenCalledTimes(1);
      expect(
        (setBuilderState.mock.calls[0]![0] as { builderCollectionName: string })
          .builderCollectionName
      ).toBe('orders');
      c.dispose();
    });

    it('keeps the cached tab record in step with each persist', async () => {
      // A spy, not a read-back: nothing in this root subscribes to `tabGetQuery`, so it has no
      // cache here (the query tab's own `createQuery` is what binds it in the app).
      const write = vi.spyOn(tabGetQuery, 'write').mockImplementation(() => {});
      const peek = vi
        .spyOn(tabGetQuery, 'peek')
        .mockReturnValue({ id: 'tab-1', type: 'query' } as never);
      const { c } = setup();
      c.api.setInitialBuilderStages([mkStage('$match')]);
      await c.api.seed();
      c.api.onAddStage('$sort');
      vi.advanceTimersByTime(1000);

      const call = write.mock.calls.at(-1) as unknown as [string, (tab: unknown) => unknown];
      expect(call[0]).toBe('tab-1');
      const patched = call[1]({ id: 'tab-1', type: 'query', code: 'x' }) as {
        code: string;
        builderStages: { operator: string }[];
      };
      expect(patched.code).toBe('x');
      expect(patched.builderStages.map((s) => s.operator)).toEqual(['$match', '$sort']);
      // A record that is not a query tab passes through untouched.
      const other = { id: 'tab-1', type: 'markdown' };
      expect(call[1](other)).toBe(other);
      c.dispose();
      write.mockRestore();
      peek.mockRestore();
    });

    it('auto-preview fires a preview 1500ms after a body edit when enabled', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAutoPreviewToggle(); // autoPreview on
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ a: 1 }' });
      expect(executePreview).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1500);
      expect(executePreview).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('auto-preview does not fire when disabled', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ a: 1 }' });
      await vi.advanceTimersByTimeAsync(1500);
      expect(executePreview).not.toHaveBeenCalled();
      c.dispose();
    });

    it('auto-preview does not fire when Auto is switched off inside the delay', async () => {
      // The timer was armed while Auto was on, and nothing re-read the toggle when it fired.
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAutoPreviewToggle(); // on
      const id = c.api.stages.value[0]!.id;
      c.api.onUpdateStage(id, { body: '{ a: 1 }' });
      c.api.onAutoPreviewToggle(); // off, before the 1500ms
      await vi.advanceTimersByTimeAsync(1500);
      expect(executePreview).not.toHaveBeenCalled();
      c.dispose();
    });

    it('auto-preview never runs a prefix that holds an enabled $out or $merge', async () => {
      // An automatic preview must not write. On a connection without write protection the confirm
      // never asks, so a body edit on `$merge` would write to the target 1.5s later.
      for (const writer of ['$out', '$merge']) {
        const { c, executePreview } = setup();
        c.api.setConnectionId('conn-1');
        c.api.setDbName('db');
        c.api.onAddStage('$match');
        c.api.onAddStage(writer);
        c.api.onAutoPreviewToggle(); // on
        const writerId = c.api.stages.value[1]!.id;
        c.api.onUpdateStage(writerId, { body: '"target"' });
        await vi.advanceTimersByTimeAsync(1500);
        expect(executePreview).not.toHaveBeenCalled();

        // A stage BEFORE the writer still previews: its prefix does not include it.
        const matchId = c.api.stages.value[0]!.id;
        c.api.onUpdateStage(matchId, { body: '{ a: 1 }' });
        await vi.advanceTimersByTimeAsync(1500);
        expect(executePreview).toHaveBeenCalledTimes(1);
        c.dispose();
      }
    });

    it('accepted delta: a blank-builder mount fires no onChange and no persist until the first change', async () => {
      // Mount-time effects that echo the empty-pipeline skeleton through onChange (300ms) and
      // persist empty builder state (1000ms) would fire even when the seed wrote nothing.
      // `debounced()` only emits when `stateRevision` moves, and a blank seed writes neither
      // collectionName nor stages, so nothing fires until the first real change. The
      // switch-to-editor hand-off writes the code at the moment it matters.
      const { c, setBuilderState } = setup();
      const onChange = vi.fn();
      c.api.setOnChange(onChange);
      // A truly blank mount: no initial stages, empty code, no default, no schemas.
      await c.api.seed();
      vi.advanceTimersByTime(1000); // past BOTH debounce boundaries (300 + 1000)
      expect(onChange).not.toHaveBeenCalled();
      expect(setBuilderState).not.toHaveBeenCalled();

      // The FIRST real change fires both, on their own schedules.
      c.api.onAddStage('$match');
      vi.advanceTimersByTime(300);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(setBuilderState).not.toHaveBeenCalled(); // persist still pending
      vi.advanceTimersByTime(700);
      expect(setBuilderState).toHaveBeenCalledTimes(1);
      c.dispose();
    });
  });

  /**
   * A stage's preview is the pipeline run from the top down to that stage, so every stage above it
   * is part of the answer. An edit above a stage must drop its stored preview: otherwise the card
   * keeps showing what the OLD pipeline returned, doc count and timing included, as current, and
   * with auto-preview off (the default) nothing recomputes it.
   */
  describe('previews an edit invalidated', () => {
    type BuilderController = ReturnType<typeof setup>['c'];

    /** Three stages, each with a stored preview. Returns their ids in pipeline order. */
    async function threePreviewedStages(c: BuilderController): Promise<string[]> {
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAddStage('$sort');
      c.api.onAddStage('$group');
      const ids = c.api.stages.value.map((stage) => stage.id);
      for (let i = 0; i < ids.length; i++) await c.api.runToStage(i);
      expect(Object.keys(c.api.previewResults.value).sort()).toEqual([...ids].sort());
      return ids;
    }

    const previewed = (c: BuilderController): string[] => Object.keys(c.api.previewResults.value);

    it('drops the stage the insert pushed down, and keeps the one above it', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second, third] = await threePreviewedStages(c);

      c.api.onAddStageAt('$limit', 1);

      expect(previewed(c)).toEqual([first!]);
      expect(previewed(c)).not.toContain(second!);
      expect(previewed(c)).not.toContain(third!);
      c.dispose();
    });

    it("takes the removed stage's own entry with it", async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second] = await threePreviewedStages(c);

      c.api.onRemoveStage(second!);

      // A removed stage leaves no orphan entry in the record.
      expect(previewed(c)).toEqual([first!]);
      c.dispose();
    });

    it('drops from the first moved position down after a reorder', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second, third] = await threePreviewedStages(c);

      c.api.onMoveStage(third!, 'up');

      expect(previewed(c)).toEqual([first!]);
      expect(previewed(c)).not.toContain(second!);
      c.dispose();
    });

    it('drops from the first moved position down after a drag', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, , third] = await threePreviewedStages(c);

      c.api.onDragEnd({ active: { id: third! }, over: { id: first! } } as never);

      expect(previewed(c)).toEqual([]);
      c.dispose();
    });

    it('drops what is below a stage that was switched off', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second] = await threePreviewedStages(c);

      c.api.onUpdateStage(second!, { enabled: false });

      expect(previewed(c)).toEqual([first!]);
      c.dispose();
    });

    it('drops everything when every stage is disabled at once', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      await threePreviewedStages(c);

      c.api.onDisableAll();

      expect(previewed(c)).toEqual([]);
      c.dispose();
    });

    it('drops from the changed stage down when its operator changes', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second] = await threePreviewedStages(c);

      c.api.onUpdateStage(second!, { operator: '$skip' });

      expect(previewed(c)).toEqual([first!]);
      c.dispose();
    });

    /**
     * The one edit that spares the stage's own preview: dropping it would blank the card being
     * typed into, and the auto-preview timer already owns that recompute. What is below it is
     * wrong either way.
     */
    it("keeps the edited stage's own preview on a body keystroke, and drops the rest", async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second, third] = await threePreviewedStages(c);

      c.api.onUpdateStage(second!, { body: '{ n: 1 }' });

      expect(previewed(c).sort()).toEqual([first!, second!].sort());
      expect(previewed(c)).not.toContain(third!);
      c.dispose();
    });

    it('leaves every preview alone when a stage is only collapsed', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const ids = await threePreviewedStages(c);

      c.api.onUpdateStage(ids[0]!, { collapsed: true });
      c.api.onCollapseAll();
      c.api.onExpandAll();

      expect(previewed(c).sort()).toEqual([...ids].sort());
      c.dispose();
    });

    it('leaves every preview alone when a stage is appended at the end', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const ids = await threePreviewedStages(c);

      c.api.onAddStage('$limit');

      expect(previewed(c).sort()).toEqual([...ids].sort());
      c.dispose();
    });

    it('drops what an undo took back', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second, third] = await threePreviewedStages(c);

      // Undoing the third `onAddStage` shortens the list, so index 2 — `third` — goes.
      c.api.undo();

      expect(previewed(c).sort()).toEqual([first!, second!].sort());
      expect(previewed(c)).not.toContain(third!);
      c.dispose();
    });

    it('drops everything a template replaces', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      await threePreviewedStages(c);

      c.api.onApplyTemplate([{ operator: '$match', body: '{}' }]);

      expect(previewed(c)).toEqual([]);
      c.dispose();
    });

    /**
     * The kept preview is marked, not trusted: after a body edit it says it is out of date, because
     * auto-preview is off by default.
     */
    it('marks the kept preview out of date after a body edit, and current again when the body goes back', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: [{ a: 1 }] });
      const [first, second] = await threePreviewedStages(c);
      const stageNow = (id: string) => c.api.stages.value.find((s) => s.id === id)!;
      const original = stageNow(second!).body;

      c.api.onUpdateStage(second!, { body: '{ n: 1 }' });
      expect(isPreviewStale(c.api.previewResults.value[second!], stageNow(second!))).toBe(true);
      expect(isPreviewStale(c.api.previewResults.value[first!], stageNow(first!))).toBe(false);

      c.api.onUpdateStage(second!, { body: original });
      expect(isPreviewStale(c.api.previewResults.value[second!], stageNow(second!))).toBe(false);
      c.dispose();
    });

    it('clears every preview when the collection, database or connection changes', async () => {
      for (const change of [
        (c: BuilderController) => c.api.onCollectionChange('orders'),
        (c: BuilderController) => c.api.setDbName('other'),
        (c: BuilderController) => c.api.setConnectionId('conn-2')
      ]) {
        const { c, setPreviewResult } = setup();
        setPreviewResult({ success: true, result: [{ a: 1 }] });
        await threePreviewedStages(c);

        change(c);

        expect(previewed(c)).toEqual([]);
        c.dispose();
      }
    });
  });

  describe('a preview that lands late', () => {
    function holdNextPreview(executePreview: ReturnType<typeof setup>['executePreview']) {
      let release: (value: { success: boolean; result: unknown }) => void = () => {};
      executePreview.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      );
      return (value: { success: boolean; result: unknown }) => release(value);
    }

    it('is dropped when a stage above its target changed while it ran', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAddStage('$sort');
      const [first, second] = c.api.stages.value.map((s) => s.id);
      const release = holdNextPreview(executePreview);

      const run = c.api.runToStage(1);
      c.api.onUpdateStage(first!, { body: '{ changed: 1 }' });
      release({ success: true, result: [{ old: true }] });
      await run;

      expect(c.api.previewResults.value[second!]).toBeUndefined();
      expect(c.api.previewLoadingId.value).toBeNull();
      c.dispose();
    });

    it("is kept, and out of date, when only the target's own body changed while it ran", async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      const release = holdNextPreview(executePreview);

      const run = c.api.runToStage(0);
      c.api.onUpdateStage(id, { body: '{ typed: 1 }' });
      release({ success: true, result: [{ a: 1 }] });
      await run;

      const result = c.api.previewResults.value[id];
      expect(result?.data).toEqual([{ a: 1 }]);
      expect(isPreviewStale(result, c.api.stages.value[0]!)).toBe(true);
      c.dispose();
    });

    it('is dropped when the collection changed while it ran', async () => {
      const { c, executePreview } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      const release = holdNextPreview(executePreview);

      const run = c.api.runToStage(0);
      c.api.onCollectionChange('orders');
      release({ success: true, result: [{ a: 1 }] });
      await run;

      expect(c.api.previewResults.value[id]).toBeUndefined();
      c.dispose();
    });

    it('does not overwrite a newer run of the same stage', async () => {
      const { c, executePreview, setPreviewResult } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      const id = c.api.stages.value[0]!.id;
      const releaseFirst = holdNextPreview(executePreview);

      const slow = c.api.runToStage(0);
      setPreviewResult({ success: true, result: [{ newer: true }] });
      await c.api.runToStage(0);
      releaseFirst({ success: true, result: [{ older: true }] });
      await slow;

      expect(c.api.previewResults.value[id]?.data).toEqual([{ newer: true }]);
      c.dispose();
    });
  });

  describe('the stage a failure names', () => {
    it('is stored with the failed preview when it is an earlier stage', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({
        success: false,
        result: null,
        error: "$group the field 'total' must be an accumulator object"
      });
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      c.api.onAddStage('$sort');
      const sortId = c.api.stages.value[2]!.id;
      await c.api.runToStage(2);
      expect(c.api.previewResults.value[sortId]?.namedStage).toEqual({
        index: 1,
        operator: '$group'
      });
      c.dispose();
    });

    it('is left out on a success and when the message names the stage that was run', async () => {
      const { c, setPreviewResult } = setup();
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      c.api.onAddStage('$group');
      const groupId = c.api.stages.value[1]!.id;
      setPreviewResult({ success: false, result: null, error: '$group needs an _id' });
      await c.api.runToStage(1);
      expect(c.api.previewResults.value[groupId]?.namedStage).toBeUndefined();
      c.dispose();
    });
  });

  describe('the capped flag', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({ i }));

    it('is set when the appended $limit filled up', async () => {
      const { c, setPreviewResult } = setup();
      setPreviewResult({ success: true, result: twenty });
      c.api.setConnectionId('conn-1');
      c.api.setDbName('db');
      c.api.onAddStage('$match');
      await c.api.runToStage(0);
      expect(c.api.previewResults.value[c.api.stages.value[0]!.id]?.capped).toBe(true);
      c.dispose();
    });

    it('is not set below the cap, with the cap off, or when the stage is its own $limit', async () => {
      const cases: Array<[string, unknown[], boolean]> = [
        ['$match', twenty.slice(0, 12), true],
        ['$match', twenty, false],
        ['$limit', twenty, true]
      ];
      for (const [operator, result, capOn] of cases) {
        const { c, setPreviewResult } = setup();
        setPreviewResult({ success: true, result });
        c.api.setConnectionId('conn-1');
        c.api.setDbName('db');
        if (!capOn) c.api.onSampleLimitToggle();
        c.api.onAddStage(operator);
        await c.api.runToStage(0);
        expect(c.api.previewResults.value[c.api.stages.value[0]!.id]?.capped).toBe(false);
        c.dispose();
      }
    });

    it('is set when the server cut the result at its own cap, with the output cap off or not added', async () => {
      // The sidecar reads at most 200 documents of a preview (1000 with the cap off) and says so
      // with `hasMore`. A `$limit 500` stage gets no appended cap, so only `hasMore` tells.
      for (const [operator, capOn] of [
        ['$match', false],
        ['$limit', true]
      ] as const) {
        const { c, setPreviewResult } = setup();
        setPreviewResult({ success: true, result: twenty, hasMore: true });
        c.api.setConnectionId('conn-1');
        c.api.setDbName('db');
        if (!capOn) c.api.onSampleLimitToggle();
        c.api.onAddStage(operator);
        await c.api.runToStage(0);
        expect(c.api.previewResults.value[c.api.stages.value[0]!.id]?.capped, operator).toBe(true);
        c.dispose();
      }
    });
  });
});
