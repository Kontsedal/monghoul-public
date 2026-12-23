/**
 * A **bridge** test: the real `AdvancedExplainView` over a MongoDB explain, rendered through the
 * real `useExplainViewBridge`, `createAppRoot` and the service-registration path. It owns the
 * reactivity gates of what only MongoDB has in the plan section:
 *
 * - **Push seam `data`**: a fresh explain re-renders the plan's findings.
 * - **The getIndexes read**: an index list that covers an offer drops the finding's index
 *   action while `data` holds; a second case covers another collection's offer.
 * - **Solo mover `canCreateIndex`**: a `connectionName`-only push makes Create index appear.
 * - **Solo mover `canProfileCandidates`**: a `code`-only push makes Compare candidates appear.
 * - **Solo mover `isProfilingCandidates`**: a failed profile whose gate is already false clears
 *   the pending line.
 * - **The pending flag and the plans cache**: Compare candidates shows the pending line, the
 *   settled profile shows each rejected plan's trial, and a fresh explain brings the button back.
 *
 * Only `@renderer/platform/client` is mocked (the root's `deps.trpc`), with `tab.executePreview` for the
 * profile and `connectionTree.getIndexes` answering per collection. All payload holders are
 * hoisted module constants, so their identity stays stable.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { indexesQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  __resetServicesForTest,
  registerModalService,
  registerToastService
} from '@renderer/platform/services';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { indexStore, profileGate } = vi.hoisted(() => ({
  /** Per-collection `getIndexes` answers, read by the vanilla fetcher below. */
  indexStore: { byCollection: {} as Record<string, unknown> },
  /** Held profile write: `release(result)` settles the in-flight `.mutate`. */
  profileGate: { release: (_r: unknown) => {}, calls: [] as unknown[] }
}));

/**
 * No `@renderer/trpc-client` mock: `getIndexes` is olas-owned (the controller subscribes it), so
 * it arrives through the vanilla client, the usual bridge-test pattern for a flipped read.
 */
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    tab: {
      executePreview: {
        mutate: (input: unknown) =>
          new Promise((resolve) => {
            profileGate.calls.push(input);
            profileGate.release = (r: unknown) => resolve(r);
          })
      }
    },
    connectionTree: {
      getIndexes: {
        query: async (input: { collectionName: string }) =>
          indexStore.byCollection[input.collectionName] ?? []
      }
    }
  }
}));

import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import type { ExplainViewProps } from '@renderer/results/views/explainView/explainView.types';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { useSession } from '@tests/helpers/client/useSession';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The mount point takes its `api` as a prop; in the app `resultViewerController`'s `views`
 * collection owns the member and the hub's view hands it down. This harness stands in for that
 * owner with a session of its own (the `resultViewer.bridge.client.test.tsx` shape), seeding what the
 * collection factory peeks. The gate is the same: a real bridge over a real controller under a
 * real root.
 */
function ExplainViewHarness(props: ExplainViewProps) {
  const api = useSession(explainViewController, undefined);
  return <AdvancedExplainView api={api} {...props} />;
}

/** COLLSCAN with an equality filter → a `{ status: 1 }` suggestion; grade COLLSCAN. */
const COLLSCAN_EXPLAIN: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    plannerVersion: '1',
    winningPlan: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } },
    rejectedPlans: []
  },
  executionStats: {
    nReturned: 5,
    totalDocsExamined: 10000,
    totalKeysExamined: 0,
    executionTimeMillis: 120,
    executionStages: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } }
  }
};

/** Efficient IXSCAN, grade Optimal, one rejected plan → the Compare-candidates button. */
const IXSCAN_EXPLAIN: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    plannerVersion: '1',
    winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } },
    rejectedPlans: [{ stage: 'COLLSCAN' }]
  },
  executionStats: {
    nReturned: 10,
    totalDocsExamined: 10,
    totalKeysExamined: 10,
    executionTimeMillis: 2,
    executionStages: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } }
  }
};

/** A second re-explain object (new identity) with a rejected plan — the invalidator. */
const IXSCAN_EXPLAIN_2: Record<string, unknown> = {
  queryPlanner: {
    namespace: 'testdb.users',
    plannerVersion: '1',
    winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'name_1' } },
    rejectedPlans: [{ stage: 'COLLSCAN' }]
  },
  executionStats: {
    nReturned: 8,
    totalDocsExamined: 8,
    totalKeysExamined: 8,
    executionTimeMillis: 1,
    executionStages: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'name_1' } }
  }
};

/** The richer allPlansExecution payload the profile write returns. */
const PROFILE_RESULT = {
  success: true,
  result: {
    queryPlanner: {
      namespace: 'testdb.users',
      winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } },
      rejectedPlans: [{ stage: 'COLLSCAN' }]
    },
    executionStats: {
      nReturned: 10,
      totalDocsExamined: 10,
      totalKeysExamined: 10,
      executionTimeMillis: 2,
      executionStages: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'email_1' } },
      allPlansExecution: [
        {
          nReturned: 10,
          totalDocsExamined: 10,
          totalKeysExamined: 10,
          executionTimeMillisEstimate: 2
        },
        {
          nReturned: 10,
          totalDocsExamined: 401,
          totalKeysExamined: 399,
          executionTimeMillisEstimate: 8
        }
      ]
    }
  }
};

const COVERING_STATUS_INDEX = [{ key: { status: 1 }, name: 'status_1' }];

/** A COLLSCAN `$cursor` on `users` and a `$lookup` that reads `orders` by `userId`. */
const LOOKUP_EXPLAIN: Record<string, unknown> = {
  explainVersion: '1',
  stages: [
    { $cursor: COLLSCAN_EXPLAIN },
    { $lookup: { from: 'orders', localField: '_id', foreignField: 'userId', as: 'orders' } }
  ]
};

beforeEach(() => {
  indexStore.byCollection = {};
  profileGate.release = () => {};
  profileGate.calls = [];
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

async function renderExplain(props: {
  data: Record<string, unknown>;
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
  tabId?: string;
  code?: string;
}) {
  const harness = testHarness();
  const view = render(<ExplainViewHarness {...props} />, { wrapper: harness.wrapper });
  await act(async () => {}); // let useSession's layout effect build the controller + push
  return { view, harness };
}

/** Select a row of the plan by its node id, which opens its panel. */
function openNode(id: string) {
  const row = document.querySelector(`[data-plan-node="${id}"]`);
  if (!row) throw new Error(`no row ${id}`);
  fireEvent.click(row);
}

const panel = () => screen.queryByTestId('plan-node-panel');

const STATUS_COMMAND = `db.collection('users').createIndex({"status":1})`;
/** The panel's code block that holds `text`: the block splits a command into parts. */
const codeBlock = (text: string) =>
  [...document.querySelectorAll('[data-testid="plan-code"]')].find(
    (block) => block.textContent === text
  ) ?? null;

describe('ExplainView bridge, MongoDB: the data push', () => {
  it('re-renders the plan when a fresh explain is pushed', async () => {
    const { view } = await renderExplain({ data: COLLSCAN_EXPLAIN, collectionName: 'users' });
    // The access line says the scan; its note leaves the verdict line.
    expect(screen.getByTestId('plan-access-chip')).toHaveTextContent('Full scan · testdb.users');
    // The engine's word leaves the chip and stays in its tooltip.
    expect(screen.getByTestId('plan-access-chip')).not.toHaveTextContent('COLLSCAN');
    expect(screen.getByTestId('plan-access-chip').getAttribute('data-tip')).toContain(
      'COLLSCAN reads testdb.users with no index'
    );
    // The chip's tip opens on keyboard focus too, not on hover only.
    expect(screen.queryByTestId('plan-access-tip')).toBeNull();
    fireEvent.focus(screen.getByTestId('plan-access-chip'));
    expect(screen.getByTestId('plan-access-tip')).toHaveTextContent(
      'COLLSCAN reads testdb.users with no index'
    );
    fireEvent.blur(screen.getByTestId('plan-access-chip'));
    expect(screen.queryByTestId('plan-access-tip')).toBeNull();
    await act(async () => {
      view.rerender(<ExplainViewHarness data={IXSCAN_EXPLAIN} collectionName="users" />);
    });
    // The access line says the index; its good sign leaves the verdict line.
    expect(screen.getByTestId('plan-access-chip')).toHaveTextContent(
      'Index scan · testdb.users · email_1'
    );
    expect(screen.queryByText('COLLSCAN reads testdb.users with no index')).toBeNull();
  });
});

describe('ExplainView bridge, MongoDB: the index lists', () => {
  it('drops the index offer when a covering index arrives, with data held', async () => {
    await renderExplain({
      data: COLLSCAN_EXPLAIN,
      connectionId: 'conn-1',
      connectionName: 'Local',
      dbName: 'testdb',
      collectionName: 'users'
    });
    await act(async () => {
      await flush();
    });
    act(() => openNode('0'));
    expect(codeBlock(STATUS_COMMAND)).not.toBeNull();

    indexStore.byCollection = { users: COVERING_STATUS_INDEX };
    await act(async () => {
      indexesQuery.invalidate('conn-1', 'testdb', 'users');
      await flush();
    });
    expect(codeBlock(STATUS_COMMAND)).toBeNull();
    // The finding stays: the scan still read the whole collection.
    expect(panel()).toHaveTextContent('COLLSCAN reads testdb.users with no index');
  });

  it("drops another collection's offer when that collection's own list covers it", async () => {
    indexStore.byCollection = { orders: [{ key: { userId: 1 }, name: 'userId_1' }] };
    await renderExplain({
      data: LOOKUP_EXPLAIN,
      connectionId: 'conn-1',
      connectionName: 'Local',
      dbName: 'testdb',
      collectionName: 'users'
    });
    await act(async () => {
      await flush();
    });
    act(() => openNode('0.1'));
    expect(panel()).toHaveTextContent('$lookup reads orders by userId');
    expect(screen.queryByText(`db.collection('orders').createIndex({"userId":1})`)).toBeNull();
  });
});

describe('ExplainView bridge, MongoDB: Create index', () => {
  it('shows Create index when connectionName is pushed in alone, and opens the window', async () => {
    const props = { data: COLLSCAN_EXPLAIN, connectionId: 'conn-1', dbName: 'testdb' };
    const open = vi.fn();
    registerModalService({ openRegistry: open } as never);
    const { view } = await renderExplain(props);
    act(() => openNode('0'));
    expect(screen.getByRole('button', { name: /^Copy index$/ })).toBeInTheDocument();
    expect(screen.queryByTestId('plan-create-index')).toBeNull();

    await act(async () => {
      view.rerender(<ExplainViewHarness {...props} connectionName="Local" />);
    });
    fireEvent.click(screen.getByTestId('plan-create-index'));
    expect(open).toHaveBeenCalledWith('create-index', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      dbName: 'testdb',
      collectionName: 'users',
      initialKeys: { status: 1 }
    });
  });
});

describe('ExplainView bridge, MongoDB: Compare candidates', () => {
  const ready = {
    data: IXSCAN_EXPLAIN,
    connectionId: 'conn-1',
    connectionName: 'Local',
    dbName: 'testdb',
    tabId: 'tab-1'
  };

  it('shows Compare candidates when a code-only push arrives', async () => {
    const { view } = await renderExplain(ready);
    expect(screen.getByText('Rejected plans (1)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Profile rejected plans' })).toBeNull();
    await act(async () => {
      view.rerender(<ExplainViewHarness {...ready} code="db.users.find()" />);
    });
    expect(screen.getByRole('button', { name: 'Profile rejected plans' })).toBeInTheDocument();
  });

  it('names the shard of each rejected plan of a sharded explain', async () => {
    const sharded = JSON.parse(
      readFileSync(
        join(REPO_ROOT, 'tests/fixtures/mongodbExplains/find-sharded-all.8.json'),
        'utf8'
      )
    ) as Record<string, unknown>;
    await renderExplain({ ...ready, data: sharded });
    expect(screen.getByText('Rejected plans (2)')).toBeInTheDocument();
    const names = screen.getAllByTestId('plan-candidate').map((each) => each.textContent ?? '');
    expect(names[0]).toMatch(/^Rejected plan 1 on sh8b · 0 returned · 192 docs examined/);
    expect(names[1]).toMatch(/^Rejected plan 2 on sh8a · 0 returned · 211 docs examined/);
  });

  it('clears the pending line when a failed profile settles with the gate already false', async () => {
    const { view } = await renderExplain({ ...ready, code: 'db.users.find()' });
    fireEvent.click(screen.getByRole('button', { name: 'Profile rejected plans' }));
    await act(async () => {});
    expect(screen.getByText('Running each candidate plan…')).toBeInTheDocument();
    await act(async () => {
      view.rerender(<ExplainViewHarness {...ready} code="" />);
    });
    await act(async () => {
      profileGate.release({ success: false, error: 'boom' });
      await flush();
    });
    expect(screen.queryByText('Running each candidate plan…')).toBeNull();
  });

  it("shows each rejected plan's trial, and a fresh explain brings the button back", async () => {
    const { view } = await renderExplain({ ...ready, code: 'db.users.find()' });
    fireEvent.click(screen.getByRole('button', { name: 'Profile rejected plans' }));
    await act(async () => {});
    expect(profileGate.calls).toEqual([
      expect.objectContaining({ explain: true, explainVerbosity: 'allPlansExecution' })
    ]);
    await act(async () => {
      profileGate.release(PROFILE_RESULT);
      await flush();
    });
    expect(screen.getByTestId('plan-candidate')).toHaveTextContent('401 docs examined');
    expect(screen.queryByRole('button', { name: 'Profile rejected plans' })).toBeNull();

    await act(async () => {
      view.rerender(
        <ExplainViewHarness {...ready} data={IXSCAN_EXPLAIN_2} code="db.users.find()" />
      );
    });
    expect(screen.getByRole('button', { name: 'Profile rejected plans' })).toBeInTheDocument();
  });
});
