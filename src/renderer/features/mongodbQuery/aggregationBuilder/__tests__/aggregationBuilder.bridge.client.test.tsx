/**
 * A bridge test (`.wiki/pitfalls/bridge-seam-testing.md`): the real `AggregationBuilder` view
 * rendered through the real `useAggregationBuilderBridge` and `createAppRoot`, because these
 * seams cannot break loudly anywhere else. It covers the memo entries that can move alone
 * (`showCodePanel`, `autoPreview`, `sampleLimit`, `codePanelCode`, `unreadableCode`,
 * `stageSearch`, `serverVersion`; the header of `aggregationBuilder.bridge.ts` lists all of
 * them), the push seams (the one-shot `seed()`, `dbSchemas`, `currentConnection`), the swap of
 * the `onChange` callback, the keyboard undo and redo listener, and the StrictMode
 * construct-twice cycle.
 *
 * `vi.mock('@renderer/platform/client')` provides the profile reads the bridge wires; nothing here
 * triggers a mutation. The Monaco surfaces come in through `@renderer/editor/lazy`, so the
 * editor subsystem is not stubbed as a whole. `CONNECTIONS` is a hoisted constant, so its `data`
 * keeps one identity and never churns.
 */
import { OlasProvider } from '@kontsedal/olas-react';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { aggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller';
import { AggregationBuilder } from '@renderer/features/mongodbQuery/aggregationBuilder/index';
import {
  __resetServicesForTest,
  registerConfirmService,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import type { BuilderStage } from '@shared/types';
import {
  act,
  fireEvent,
  render,
  screen,
  waitForElementToBeRemoved,
  within
} from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The mount point takes its `api` as a prop. This harness stands in for its owner,
 * `queryTabController`, with a session of its own (the `resultViewer.bridge.client.test.tsx` shape); the
 * bridge, controller and root are all real.
 */
function AggregationBuilderHarness(props: Omit<Parameters<typeof AggregationBuilder>[0], 'api'>) {
  const api = useSession(aggregationBuilderController, { tabId: props.tabId });
  return <AggregationBuilder {...props} api={api} />;
}

const { CONNECTIONS, connectionsStore } = vi.hoisted(() => {
  const CONNECTIONS = [
    {
      id: 'conn-1',
      name: 'Prod',
      serverVersion: '7.0.0',
      writeProtection: { enabled: true }
    }
  ];
  // A mutable holder so one case can swap the payload to a NEW array ref and rerender (the
  // serverVersion solo-mover gate). It resets to the module constant in beforeEach, so the payload
  // identity stays stable in every other case.
  return { CONNECTIONS, connectionsStore: { current: CONNECTIONS as unknown } };
});

// `profilesQuery` is olas-owned: the controller subscribes it and derives `currentConnection` off
// the pushed `connectionId`, so the read goes through the vanilla client.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    // The profile routes, over the same rows. Imported at call time: this factory is hoisted above
    // every import.
    providerProfiles: {
      list: {
        query: async () =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => connectionsStore.current as unknown[])
            .list.query()
      },
      get: {
        query: async (input: { connectionId: string }) =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => connectionsStore.current as unknown[])
            .get.query(input)
      }
    }
  }
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyCodePreviewPanel: ({ code }: { code: string }) => (
    <pre data-testid="agg-code-panel">{code}</pre>
  ),
  LazyStageEditor: ({ value }: { value?: string }) => <div data-testid="stage-editor">{value}</div>
}));

const SCHEMAS_USERS_ORDERS: DbSchema[] = [
  { collectionName: 'users', schema: { fields: [], sampleSize: 10, analyzedAt: '2024-01-01' } },
  { collectionName: 'orders', schema: { fields: [], sampleSize: 10, analyzedAt: '2024-01-01' } }
];

function mkStage(operator: string, body = '{}'): BuilderStage {
  return { id: crypto.randomUUID(), operator, body, enabled: true, collapsed: false };
}

interface Props {
  tabId: string;
  code: string;
  connectionId: string;
  dbName: string;
  dbSchemas: DbSchema[];
  defaultCollection?: string;
  onChange: (code: string) => void;
  initialBuilderStages?: BuilderStage[];
  initialBuilderCollectionName?: string;
}

function baseProps(overrides: Partial<Props> = {}): Props {
  return {
    tabId: 'tab-1',
    code: '',
    connectionId: '',
    dbName: '',
    dbSchemas: [],
    defaultCollection: undefined,
    onChange: vi.fn(),
    initialBuilderStages: undefined,
    initialBuilderCollectionName: undefined,
    ...overrides
  };
}

beforeEach(() => {
  connectionsStore.current = CONNECTIONS;
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
  registerTipsService({ show: () => {} });
  registerConfirmService({ ask: async () => true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderBuilder(props: Props) {
  const { wrapper } = testHarness();
  const view = render(<AggregationBuilderHarness {...props} />, { wrapper });
  await act(async () => {}); // let useSession's layout effect build the controller
  return view;
}

/** Opens the header's `⋯` menu and picks one of its items by name. */
async function pickPipelineAction(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId('agg-pipeline-menu'));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name }));
  });
}

const stageCount = () => screen.getByTestId('agg-stage-count').textContent;

describe('AggregationBuilder bridge — the seed push', () => {
  it('renders the seeded initialBuilderStages as stage cards', async () => {
    // Without the seed effect, stages stay [] and the empty state renders instead.
    await renderBuilder(
      baseProps({ initialBuilderStages: [mkStage('$match'), mkStage('$group')] })
    );
    expect(screen.getByTestId('agg-stage-0')).toBeInTheDocument();
    expect(screen.getByTestId('agg-stage-1')).toBeInTheDocument();
  });
});

describe('AggregationBuilder bridge — the dbSchemas push', () => {
  it('updates the collection options when a new schema list arrives', async () => {
    // With no schemas the selector falls back to a plain <input> (no testid); a populated list
    // turns it into the searchable Select.
    const { wrapper } = testHarness();
    const props = baseProps({ initialBuilderStages: [mkStage('$match')], dbSchemas: [] });
    const view = render(<AggregationBuilderHarness {...props} />, { wrapper });
    await act(async () => {});
    expect(screen.queryByTestId('agg-collection-selector')).toBeNull();

    await act(async () => {
      view.rerender(<AggregationBuilderHarness {...props} dbSchemas={SCHEMAS_USERS_ORDERS} />);
    });
    expect(screen.getByTestId('agg-collection-selector')).toBeInTheDocument();
  });
});

describe('AggregationBuilder bridge — the currentConnection push (write protection)', () => {
  it('raises the write-protected badge for a destructive pipeline on a protected connection', async () => {
    // `currentConnection` is derived from the bridge's own `profilesQuery` read and pushed in;
    // `isWriteProtected` reads it. Without the push, `currentConnection` stays undefined,
    // `isWriteProtected` is always false, and the badge never appears.
    await renderBuilder(
      baseProps({
        connectionId: 'conn-1',
        dbName: 'prod',
        initialBuilderStages: [mkStage('$out')]
      })
    );
    // The push lands after the bridge's `profilesQuery` read answers, which can be after the first
    // render under load, so wait.
    expect(await screen.findByText('Write-protected')).toBeInTheDocument();
  });
});

describe('AggregationBuilder bridge — toggle solo-movers', () => {
  it('repaints the Code panel toggle when showCodePanel flips (solo)', async () => {
    await renderBuilder(baseProps());
    const toggle = () => screen.getByTestId('agg-code-toggle');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
  });

  for (const [name, testId] of [
    ['autoPreview', 'agg-auto-preview-switch'],
    ['sampleLimit', 'agg-output-cap-switch']
  ] as const) {
    it(`flips its preview switch when ${name} flips (solo)`, async () => {
      await renderBuilder(baseProps());
      await act(async () => {
        fireEvent.click(screen.getByTestId('agg-preview-settings'));
      });
      const control = () => within(screen.getByTestId(testId)).getByRole('switch');
      const before = control().getAttribute('aria-checked');
      await act(async () => {
        fireEvent.click(control());
      });
      expect(control().getAttribute('aria-checked')).not.toBe(before);
    });
  }
});

describe('AggregationBuilder bridge — the codePanelCode solo-mover', () => {
  it('shows the code formatted once the formatter answers', async () => {
    // The root's formatter is the app's own Prettier. Its answer lands after the toggle that
    // asked for it and moves nothing else, so with `codePanelCode` dropped from the memo the
    // panel keeps the code as generated.
    await renderBuilder(
      baseProps({
        initialBuilderCollectionName: 'orders',
        initialBuilderStages: [mkStage('$match', '{ status: "open" }')]
      })
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('agg-code-toggle'));
    });
    expect(
      await screen.findByText(
        "db.collection('orders').aggregate([{ $match: { status: 'open' } }]);",
        {},
        { timeout: 5000 }
      )
    ).toBeInTheDocument();
  });
});

describe('AggregationBuilder bridge — the unreadableCode solo-mover', () => {
  it('drops the notice when the first edit writes the code', async () => {
    // The notice clears when the 300ms sync writes, after the edit moved the stages. So with
    // `unreadableCode` dropped from the memo, the notice stays over the code that replaced it.
    const onChange = vi.fn();
    await renderBuilder(
      baseProps({
        code: 'db.users.countDocuments({})',
        initialBuilderStages: [mkStage('$match')],
        onChange
      })
    );
    expect(
      await screen.findByTestId('agg-unreadable-code', {}, { timeout: 5000 })
    ).toHaveTextContent('db.users.countDocuments({})');

    await pickPipelineAction('Clear Pipeline');
    await waitForElementToBeRemoved(() => screen.queryByTestId('agg-unreadable-code'), {
      timeout: 2000
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('AggregationBuilder bridge — the stageSearch solo-mover', () => {
  it('shows a whitespace-only term in the stage filter', async () => {
    // A space trims to an empty term, so `matchingStageIds` dedupes to the same `null` and only
    // `stageSearch` moves. Without `stageSearch` in the memo, the field stays empty.
    await renderBuilder(
      baseProps({
        initialBuilderStages: [
          mkStage('$match'),
          mkStage('$group'),
          mkStage('$sort'),
          mkStage('$limit')
        ]
      })
    );
    expect(screen.queryByRole('searchbox', { name: 'Filter stages' })).toBeNull();
    await pickPipelineAction('Filter Stages');
    const field = screen.getByLabelText('Filter stages') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(field, { target: { value: ' ' } });
    });
    expect((screen.getByLabelText('Filter stages') as HTMLInputElement).value).toBe(' ');
  });
});

describe('AggregationBuilder bridge — the serverVersion solo-mover', () => {
  it('re-enables version-gated stages when a connection update moves only serverVersion', async () => {
    // Mount on a 4.0.0 connection with an EMPTY pipeline: no destructive stages, so
    // `isWriteProtected` is false before AND after the swap. It is a primitive boolean,
    // Object.is-deduped, so it does not move. Nothing else reads `currentConnection`, so a new
    // connection payload (same id, same writeProtection, serverVersion 7.0.0) moves `serverVersion`
    // ALONE. `AddStageMenu` is `memo()`-wrapped and does not re-mount on open, so with
    // `serverVersion` dropped from the memo deps the open menu freezes on 4.0.0 and this case fails
    // while the rest of the suite passes.
    connectionsStore.current = [
      {
        id: 'conn-1',
        name: 'Prod',
        serverVersion: '4.0.0',
        writeProtection: { enabled: true }
      }
    ];
    const { wrapper } = testHarness();
    const props = baseProps({ connectionId: 'conn-1', dbName: 'prod' });
    const view = render(<AggregationBuilderHarness {...props} />, { wrapper });
    await act(async () => {});

    // Open the empty-state Add Stage menu (variant="primary" is the only one rendered).
    await act(async () => {
      fireEvent.click(screen.getByTestId('agg-add-stage-btn'));
    });
    const gatedBefore = screen.getByText('$setWindowFields').closest('button')!;
    expect(gatedBefore).toBeDisabled();
    expect(gatedBefore).toHaveAttribute('title', 'Requires MongoDB 5.0+');

    // Swap the payload to a NEW array ref and let the olas entry refetch it. The new object
    // identity moves the controller's `currentConnection` computed, and so `serverVersion`;
    // `isWriteProtected` dedupes on false, which is what keeps this a solo-mover gate.
    connectionsStore.current = [
      {
        id: 'conn-1',
        name: 'Prod',
        serverVersion: '7.0.0',
        writeProtection: { enabled: true }
      }
    ];
    await act(async () => {
      await profilesQuery.invalidate();
      view.rerender(<AggregationBuilderHarness {...props} />);
    });

    const gatedAfter = screen.getByText('$setWindowFields').closest('button')!;
    expect(gatedAfter).not.toBeDisabled();
    expect(gatedAfter).not.toHaveAttribute('title', 'Requires MongoDB 5.0+');
  });
});

describe('AggregationBuilder bridge — StrictMode construction', () => {
  it('constructs twice under StrictMode and the survivor renders the seeded stages', async () => {
    // <StrictMode> OUTERMOST: nested inside RTL's `wrapper` it double-renders but does NOT
    // re-invoke effects, so the controller is built once and every claim about the second
    // construction would hold vacuously. The premise is asserted in the body: each construction
    // dispatches the aggregation-builder tip exactly once, so the tip count IS the construction
    // count.
    //
    // The construct, dispose, construct cycle finishes in the LAYOUT phase, so `Bound` only ever
    // mounts with the surviving api and `seed()` is never invoked on the doomed instance. The cards
    // assertion pins the end state instead: the instance the session hands out is a seeded
    // survivor. It fails if the session ever hands `Bound` the disposed first instance (the
    // `constructed === disposed + 1` class, `useSession.client.test.tsx`), because a disposed controller's
    // writes render nothing.
    let constructions = 0;
    registerTipsService({
      show: () => {
        constructions++;
      }
    });
    const { root } = testHarness();
    render(
      <StrictMode>
        <OlasProvider root={root}>
          <AggregationBuilderHarness
            {...baseProps({ initialBuilderStages: [mkStage('$match'), mkStage('$group')] })}
          />
        </OlasProvider>
      </StrictMode>
    );
    await act(async () => {});

    expect(constructions, 'StrictMode must construct twice').toBe(2);
    expect(screen.getByTestId('agg-stage-0')).toBeInTheDocument();
    expect(screen.getByTestId('agg-stage-1')).toBeInTheDocument();
  });
});

describe('AggregationBuilder bridge — the onChange command push', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('calls the latest pushed onChange after the 300ms sync debounce', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { wrapper } = testHarness();
    // A non-empty initialBuilderStages makes the seed synchronous (no async parse under
    // fake timers) and arms the code-sync (the seed moves stateRevision).
    const props = baseProps({ initialBuilderStages: [mkStage('$match')], onChange: first });
    const view = render(<AggregationBuilderHarness {...props} />, { wrapper });
    await act(async () => {}); // build + seed
    await act(async () => {
      vi.advanceTimersByTime(300); // flush the seed-triggered sync (onChange = first)
    });
    first.mockClear();

    // Swap the callback: the bridge must re-push it.
    await act(async () => {
      view.rerender(<AggregationBuilderHarness {...props} onChange={second} />);
    });

    // Change the pipeline so the sync fires again: the menu's Clear pipeline.
    await pickPipelineAction('Clear Pipeline');
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(second).toHaveBeenCalled();
  });
});

describe('AggregationBuilder bridge — the keyboard undo listener', () => {
  it('undoes the last history action on Cmd/Ctrl+Z', async () => {
    // Seed two enabled stages, skip all (pushes history), then Ctrl+Z should restore them. Observed
    // via the stage count.
    await renderBuilder(
      baseProps({ initialBuilderStages: [mkStage('$match'), mkStage('$group')] })
    );
    expect(stageCount()).toBe('2 stages');

    await pickPipelineAction('Skip All Stages');
    expect(stageCount()).toBe('0 enabled · 2 skipped');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    });
    expect(stageCount()).toBe('2 stages');
  });

  it('redoes on Ctrl+Shift+Z, which the browser reports as an upper-case Z, and on Ctrl+Y', async () => {
    // A real keydown with Shift held carries `key: 'Z'`, so the listener must not compare against a
    // bare `'z'`.
    await renderBuilder(
      baseProps({ initialBuilderStages: [mkStage('$match'), mkStage('$group')] })
    );
    await pickPipelineAction('Skip All Stages');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    });
    expect(stageCount()).toBe('2 stages');

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true })
      );
    });
    expect(stageCount()).toBe('0 enabled · 2 skipped');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true }));
    });
    expect(stageCount()).toBe('0 enabled · 2 skipped');
  });

  it('leaves Ctrl+Z to a focused text field', async () => {
    // With no schemas the collection selector is a plain input. The listener must step aside for it
    // as it does for Monaco, or it undoes the pipeline and `preventDefault` eats the field's own
    // undo.
    await renderBuilder(
      baseProps({ initialBuilderStages: [mkStage('$match'), mkStage('$group')] })
    );
    await pickPipelineAction('Skip All Stages');
    const field = screen.getByLabelText('Collection');
    field.focus();
    const press = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    await act(async () => {
      field.dispatchEvent(press);
    });
    expect(stageCount()).toBe('0 enabled · 2 skipped');
    expect(press.defaultPrevented).toBe(false);
  });
});
