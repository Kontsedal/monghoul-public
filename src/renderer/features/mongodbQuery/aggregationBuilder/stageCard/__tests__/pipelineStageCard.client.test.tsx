import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { PipelineStageCard } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/pipelineStageCard';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StageEditorProbeProps {
  value: string;
  onChange: (value: string) => void;
  height: number;
  stageOperator: string;
  collectionNames: string[];
  onRunPreview: () => void;
  autoFocus?: boolean;
  onAutoFocus?: () => void;
}

const mocks = vi.hoisted(() => ({
  editors: [] as StageEditorProbeProps[],
  isDragging: false,
  operatorOptions: [] as Array<{ value: string; disabled?: boolean; description?: string }>
}));

vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({
    attributes: { 'data-sortable': 'true' },
    listeners: { onKeyDown: () => {} },
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: mocks.isDragging
  })
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyStageEditor: (props: StageEditorProbeProps) => {
    mocks.editors.push(props);
    return React.createElement('textarea', {
      'aria-label': `stage editor ${props.stageOperator}`,
      value: props.value,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
        props.onChange(event.target.value)
    });
  }
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string; disabled?: boolean; description?: string }>;
  }) => {
    mocks.operatorOptions = props.options;
    return React.createElement(
      'select',
      {
        'aria-label': 'stage operator',
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

const dbSchemas = [
  { collectionName: 'orders', schema: { fields: [{ name: '_id' }] } },
  { collectionName: 'customers', schema: { fields: [{ name: '_id' }] } }
] as unknown as DbSchema[];

const makeStage = (overrides: Partial<PipelineStage> = {}): PipelineStage => ({
  id: 'stage-1',
  operator: '$match',
  body: '{\n  \n}',
  enabled: true,
  collapsed: false,
  ...overrides
});

const handlers = () => ({
  onUpdate: vi.fn(),
  onRemove: vi.fn(),
  onDuplicate: vi.fn(),
  onMove: vi.fn(),
  onRunToStage: vi.fn()
});

type Handlers = ReturnType<typeof handlers>;

const renderCard = (
  stage: PipelineStage,
  props: Partial<React.ComponentProps<typeof PipelineStageCard>> = {},
  spies: Handlers = handlers()
) => {
  const result = render(
    <PipelineStageCard
      stage={stage}
      index={1}
      totalStages={3}
      isRunning={false}
      fieldPaths={['_id', 'total']}
      enumValues={new Map()}
      dbSchemas={dbSchemas}
      isPreviewLoading={false}
      {...spies}
      {...props}
    />
  );
  return { ...result, spies };
};

describe('PipelineStageCard', () => {
  beforeEach(() => {
    mocks.editors.length = 0;
    mocks.isDragging = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('offers Stop in place of Run while its own preview runs', () => {
    const onStopPreview = vi.fn();
    const { rerender, spies } = renderCard(makeStage(), { onStopPreview });
    expect(screen.queryByTestId('agg-stage-stop-1')).toBeNull();

    rerender(
      <PipelineStageCard
        stage={makeStage()}
        index={1}
        totalStages={3}
        isRunning
        fieldPaths={['_id', 'total']}
        enumValues={new Map()}
        dbSchemas={dbSchemas}
        isPreviewLoading
        onStopPreview={onStopPreview}
        {...spies}
      />
    );
    expect(screen.queryByTestId('agg-stage-run-to-here-1')).toBeNull();
    fireEvent.click(screen.getByTestId('agg-stage-stop-1'));
    expect(onStopPreview).toHaveBeenCalledTimes(1);
  });

  it('asks the body editor to take the focus only when told to', () => {
    const onEditorAutoFocus = vi.fn();
    const { rerender } = renderCard(makeStage(), { autoFocusEditor: true, onEditorAutoFocus });
    expect(mocks.editors.at(-1)!.autoFocus).toBe(true);
    expect(mocks.editors.at(-1)!.onAutoFocus).toBe(onEditorAutoFocus);
    rerender(
      <PipelineStageCard
        stage={makeStage()}
        index={1}
        totalStages={3}
        isRunning={false}
        fieldPaths={['_id', 'total']}
        enumValues={new Map()}
        dbSchemas={dbSchemas}
        isPreviewLoading={false}
        {...handlers()}
      />
    );
    expect(mocks.editors.at(-1)!.autoFocus).toBeFalsy();
  });

  it('renders the stage position, operator and description', () => {
    renderCard(makeStage());

    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'stage operator' })).toHaveValue('$match');
    expect(screen.getByText('Filter documents by conditions')).toBeInTheDocument();
  });

  it('swaps in the new template only when the body is still the old default', () => {
    const spies = handlers();
    const { unmount } = renderCard(makeStage(), {}, spies);

    fireEvent.change(screen.getByRole('combobox', { name: 'stage operator' }), {
      target: { value: '$limit' }
    });
    expect(spies.onUpdate).toHaveBeenCalledWith('stage-1', { operator: '$limit', body: '20' });

    unmount();
    const edited = handlers();
    renderCard(makeStage({ body: '{ status: "active" }' }), {}, edited);
    fireEvent.change(screen.getByRole('combobox', { name: 'stage operator' }), {
      target: { value: '$limit' }
    });
    expect(edited.onUpdate).toHaveBeenCalledWith('stage-1', {
      operator: '$limit',
      body: '{ status: "active" }'
    });
  });

  it('keeps a freshly typed body when the operator changes right after', () => {
    const spies = handlers();
    renderCard(makeStage(), {}, spies);

    // The parent has not re-rendered with the new body yet. The card must still not treat the
    // stage as untouched and clobber what was typed.
    fireEvent.change(screen.getByRole('textbox', { name: 'stage editor $match' }), {
      target: { value: '{ total: { $gt: 10 } }' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'stage operator' }), {
      target: { value: '$sort' }
    });

    expect(spies.onUpdate).toHaveBeenLastCalledWith('stage-1', {
      operator: '$sort',
      body: '{ total: { $gt: 10 } }'
    });
  });

  it('toggles enabled and collapsed through onUpdate', () => {
    const spies = handlers();
    renderCard(makeStage(), {}, spies);

    fireEvent.click(screen.getByTestId('agg-stage-toggle-1'));
    expect(spies.onUpdate).toHaveBeenCalledWith('stage-1', { enabled: false });

    fireEvent.click(screen.getByTestId('agg-stage-collapse-1'));
    expect(spies.onUpdate).toHaveBeenCalledWith('stage-1', { collapsed: true });
  });

  it('hides the editor when collapsed but keeps the preview visible', () => {
    renderCard(makeStage({ collapsed: true }), {
      previewResult: { success: true, data: [{ a: 1 }] }
    });

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('1 doc')).toBeInTheDocument();
  });

  /** Opens the row's stage menu and picks one of its items by name. */
  const pickStageAction = (name: string, index = 1) => {
    fireEvent.click(screen.getByTestId(`agg-stage-menu-${index}`));
    fireEvent.click(screen.getByRole('menuitem', { name }));
  };

  it('duplicates and removes the stage by id, from its menu', () => {
    const spies = handlers();
    renderCard(makeStage(), {}, spies);

    pickStageAction('Duplicate');
    expect(spies.onDuplicate).toHaveBeenCalledWith('stage-1');

    pickStageAction('Remove');
    expect(spies.onRemove).toHaveBeenCalledWith('stage-1');
  });

  it('disables Move Up and Move Down at each end of the pipeline', () => {
    const spies = handlers();
    const { unmount } = renderCard(makeStage(), { index: 0 }, spies);

    fireEvent.click(screen.getByTestId('agg-stage-menu-0'));
    // A disabled menu row stays reachable by the keyboard: `aria-disabled`, not `disabled`.
    expect(screen.getByRole('menuitem', { name: 'Move Up' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move Down' }));
    expect(spies.onMove).toHaveBeenCalledWith('stage-1', 'down');

    unmount();
    const last = handlers();
    renderCard(makeStage(), { index: 2, totalStages: 3 }, last);
    fireEvent.click(screen.getByTestId('agg-stage-menu-2'));
    // A disabled menu row stays reachable by the keyboard: `aria-disabled`, not `disabled`.
    expect(screen.getByRole('menuitem', { name: 'Move Down' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move Up' }));
    expect(last.onMove).toHaveBeenCalledWith('stage-1', 'up');
  });

  it('inserts a stage above or below from the menu, through the stage picker', () => {
    const onAddStageAt = vi.fn();
    renderCard(makeStage(), { onAddStageAt });

    pickStageAction('Insert Stage Below');
    fireEvent.click(within(screen.getByTestId('add-stage-menu')).getByText('$sort'));
    expect(onAddStageAt).toHaveBeenCalledWith('$sort', 2);

    pickStageAction('Insert Stage Above');
    fireEvent.click(within(screen.getByTestId('add-stage-menu')).getByText('$limit'));
    expect(onAddStageAt).toHaveBeenLastCalledWith('$limit', 1);
  });

  it('says where the stage stands in one slot: skipped, count, capped, out of date, failed', () => {
    const { rerender } = renderCard(makeStage({ enabled: false }));
    expect(screen.getByText('Skipped')).toBeInTheDocument();

    const card = (props: Partial<React.ComponentProps<typeof PipelineStageCard>>) => (
      <PipelineStageCard
        stage={makeStage({ collapsed: true })}
        index={1}
        totalStages={3}
        isRunning={false}
        fieldPaths={[]}
        enumValues={new Map()}
        dbSchemas={dbSchemas}
        isPreviewLoading={false}
        {...handlers()}
        {...props}
      />
    );
    const body = makeStage().body;
    rerender(card({ previewResult: { success: true, data: [{}, {}], forBody: body } }));
    expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('2 docs');
    rerender(card({ previewResult: { success: true, data: [{}], capped: true, forBody: body } }));
    expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('1 · capped');
    rerender(card({ previewResult: { success: true, data: [], forBody: 'an older body' } }));
    expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Out of date');
    rerender(card({ previewResult: { success: false, error: 'boom', forBody: body } }));
    expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Failed');
    rerender(card({ isPreviewLoading: true }));
    expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Running');
  });

  it('runs the pipeline up to this stage, unless it is running or disabled', () => {
    const spies = handlers();
    const { unmount } = renderCard(makeStage(), {}, spies);

    const runButton = screen.getByTitle(/Run pipeline up to this stage/);
    fireEvent.mouseEnter(runButton);
    fireEvent.click(runButton);
    fireEvent.mouseLeave(runButton);
    expect(spies.onRunToStage).toHaveBeenCalledWith(1);

    unmount();
    const busy = renderCard(makeStage(), { isRunning: true });
    expect(screen.getByTitle(/Run pipeline up to this stage/)).toBeDisabled();

    busy.unmount();
    renderCard(makeStage({ enabled: false }));
    expect(screen.getByTitle(/Run pipeline up to this stage/)).toBeDisabled();
  });

  it('lets the editor request a preview, and sizes itself for scalar stages', () => {
    const spies = handlers();
    const { unmount } = renderCard(makeStage(), {}, spies);

    // A FLOOR, not a height: the editor grows with its content, so this is the box a one-line
    // body gets: two lines plus padding.
    expect(mocks.editors.at(-1)?.height).toBe(56);
    expect(mocks.editors.at(-1)?.collectionNames).toEqual(['orders', 'customers']);
    act(() => mocks.editors.at(-1)!.onRunPreview());
    expect(spies.onRunToStage).toHaveBeenCalledWith(1);

    unmount();
    renderCard(makeStage({ operator: '$limit', body: '20' }));
    expect(mocks.editors.at(-1)?.height).toBe(36);
  });

  it('reports a syntax error after the debounce, and clears it once the body parses', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = renderCard(makeStage({ body: '{{{' }));

    expect(screen.queryByText(/Unexpected/)).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });

    // The check module loads on the first check, so the message comes later: a tick on a quiet
    // machine, over a second under coverage.
    const message = await screen.findByText(/Unexpected/, {}, { timeout: 10_000 });
    // The strip wraps the whole message, so there is no truncation for a `title` to recover.
    expect(message).not.toHaveAttribute('title');
    // The header's warning icon keeps it: that is the signal on a COLLAPSED card, where the
    // strip is not rendered at all.
    expect(screen.getAllByTitle(message.textContent!)).toHaveLength(1);

    rerender(
      <PipelineStageCard
        stage={makeStage({ body: '{ a: 1 }' })}
        index={1}
        totalStages={3}
        isRunning={false}
        fieldPaths={[]}
        enumValues={new Map()}
        dbSchemas={dbSchemas}
        isPreviewLoading={false}
        {...handlers()}
      />
    );
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await waitFor(() => expect(screen.queryByText(/Unexpected/)).toBeNull());
  });

  it('says Empty for a body with no value, not Syntax error', async () => {
    // An empty body must fail here: the generated `{ $match:  }` would fail on the server.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCard(makeStage({ body: '   ' }));

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await waitFor(() => expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Empty'));
    expect(screen.getByText('$match needs a value.')).toBeInTheDocument();
  });

  it('says Wrong type for a value the operator does not take', async () => {
    // `$limit: {}` must fail here, not wait for the server to reject it.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCard(makeStage({ operator: '$limit', body: '{}' }));

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await waitFor(() =>
      expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Wrong type')
    );
    expect(screen.getByText('$limit takes a number.')).toBeInTheDocument();
  });

  /**
   * The syntax-error triangle and the destructive-stage triangle share one slot in the header, and
   * the error one must win: a COLLAPSED `$out` or `$merge` with a broken body would otherwise show
   * nothing, because the inline message sits under the editor.
   */
  it('says Syntax error on a collapsed destructive stage too', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCard(makeStage({ operator: '$out', body: '{ unclosed: ', collapsed: true }));

    await act(async () => {
      vi.advanceTimersByTime(600);
    });

    await waitFor(() =>
      expect(screen.getByTestId('agg-stage-state')).toHaveTextContent('Syntax error')
    );
    // The destructive mark stays beside it.
    expect(screen.getByLabelText('Writes to a collection')).toBeInTheDocument();
  });

  it('warns on a destructive stage and flags write protection', () => {
    const { unmount } = renderCard(makeStage({ operator: '$out', body: '"archive"' }), {
      isWriteProtected: true
    });

    expect(screen.getByText('Protected')).toBeInTheDocument();

    unmount();
    renderCard(makeStage({ operator: '$out', body: '"archive"' }));
    expect(screen.queryByText('Protected')).toBeNull();
  });

  it('renders the lookup helper only for $lookup', () => {
    const { unmount } = renderCard(makeStage({ operator: '$match' }));
    expect(screen.queryByText(/Lookup Helper/)).toBeNull();

    unmount();
    renderCard(
      makeStage({
        operator: '$lookup',
        body: '{ from: "customers", localField: "_id", foreignField: "_id", as: "customer" }'
      })
    );
    expect(screen.getByText(/Lookup Helper/)).toBeInTheDocument();
  });

  it('drops the description and the move buttons in compact mode', () => {
    renderCard(makeStage(), { isCompact: true });

    expect(screen.queryByText('Filter documents by conditions')).toBeNull();
    expect(screen.queryByText('Run to here')).toBeNull();
    // Run, Skip and the stage menu survive, so every action stays reachable.
    expect(screen.getByTestId('agg-stage-run-to-here-1')).toBeInTheDocument();
    expect(screen.getByTestId('agg-stage-toggle-1')).toBeInTheDocument();
    expect(screen.getByTestId('agg-stage-menu-1')).toBeInTheDocument();
  });

  it('names a collapsed $facet by its branches instead of its brackets', () => {
    renderCard(
      makeStage({
        operator: '$facet',
        collapsed: true,
        body: "{ byRegion: [{ $sortByCount: '$region' }, { $limit: 5 }], total: [{ $count: 'n' }] }"
      })
    );
    expect(screen.getByText('byRegion 2 stages · total 1 stage')).toBeInTheDocument();
  });

  it('offers Edit in Code Editor on a $facet and a pipeline $lookup only', () => {
    const onEditAsCode = vi.fn();
    const { unmount } = renderCard(makeStage({ operator: '$match' }), { onEditAsCode });
    fireEvent.click(screen.getByTestId('agg-stage-menu-1'));
    expect(screen.queryByRole('menuitem', { name: 'Edit in Code Editor' })).toBeNull();
    unmount();

    renderCard(
      makeStage({
        operator: '$lookup',
        collapsed: true,
        body: "{ from: 'orders', let: { id: '$_id' }, pipeline: [], as: 'orders' }"
      }),
      { onEditAsCode }
    );
    fireEvent.click(screen.getByTestId('agg-stage-menu-1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit in Code Editor' }));
    // The stage's id, so the code editor opens at this stage.
    expect(onEditAsCode).toHaveBeenCalledExactlyOnceWith('stage-1');
  });

  it('gates the operator list by the server version, keeping the current operator', () => {
    renderCard(makeStage({ operator: '$setWindowFields', body: '{}' }), { serverVersion: '4.2.0' });
    const byValue = (op: string) => mocks.operatorOptions.find((o) => o.value === op)!;
    // $densify needs 5.1: listed, disabled, and says why.
    expect(byValue('$densify')).toMatchObject({ disabled: true, description: 'Needs MongoDB 5.1' });
    // The stage's own operator stays choosable, though this server cannot run it either.
    expect(byValue('$setWindowFields').disabled).toBe(false);
    expect(byValue('$match').disabled).toBe(false);
  });

  it('fades the card while it is being dragged', () => {
    mocks.isDragging = true;
    const { container } = renderCard(makeStage());

    expect(container.firstElementChild).toHaveStyle({ opacity: '0.5' });
    const handle = screen.getByRole('button', { name: 'Drag to reorder' });
    fireEvent.mouseEnter(handle);
    fireEvent.mouseLeave(handle);
  });
});
