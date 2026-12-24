import type { AggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}

interface AddStageMenuProbeProps {
  onAdd: (operator: string) => void;
  variant?: string;
  returnFocus?: boolean;
  serverVersion?: string;
  isWriteProtected?: boolean;
  'data-testid'?: string;
}

interface StageCardProbeProps {
  stage: PipelineStage;
  index: number;
  totalStages: number;
  fieldPaths: string[];
  previewResult?: unknown;
  isPreviewLoading: boolean;
  isCompact: boolean;
  autoFocusEditor?: boolean;
  onEditorAutoFocus?: () => void;
}

const mocks = vi.hoisted(() => ({
  isSmall: false,
  selects: [] as SelectProbeProps[],
  addMenus: [] as AddStageMenuProbeProps[],
  stageCards: [] as StageCardProbeProps[],
  dndProps: null as Record<string, unknown> | null,
  sortableProps: null as Record<string, unknown> | null,
  code: null as string | null
}));

vi.mock('@renderer/hooks/useContainerWidth', () => ({
  useContainerWidth: () => ({
    isSmall: mocks.isSmall,
    containerRef: { current: null }
  })
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selects.push(props);
    return React.createElement(
      'select',
      {
        'aria-label': props['aria-label'],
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

vi.mock('@renderer/features/mongodbQuery/aggregationBuilder/addStageMenu', () => ({
  AddStageMenu: (props: AddStageMenuProbeProps) => {
    mocks.addMenus.push(props);
    return React.createElement(
      'button',
      {
        type: 'button',
        'data-testid': props['data-testid'] ?? `add-${props.variant ?? 'default'}`,
        onClick: () => props.onAdd('$match')
      },
      `Add ${props.variant ?? 'stage'}`
    );
  }
}));

vi.mock('@renderer/features/mongodbQuery/aggregationBuilder/stageCard/pipelineStageCard', () => ({
  PipelineStageCard: (props: StageCardProbeProps) => {
    mocks.stageCards.push(props);
    return React.createElement('div', { 'data-testid': `stage-card-${props.index}` });
  }
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyCodePreviewPanel: ({ code }: { code: string }) => {
    mocks.code = code;
    return React.createElement('div', { 'data-testid': 'code-preview' }, code);
  }
}));

vi.mock('@dnd-kit/core', () => {
  const PointerSensor = function PointerSensor() {};
  const KeyboardSensor = function KeyboardSensor() {};
  return {
    closestCenter: 'closest-center',
    PointerSensor,
    KeyboardSensor,
    useSensor: (sensor: unknown, options: unknown) => ({ sensor, options }),
    useSensors: (...sensors: unknown[]) => sensors,
    DndContext: (props: Record<string, unknown> & { children: React.ReactNode }) => {
      mocks.dndProps = props;
      return React.createElement('div', { 'data-testid': 'dnd-context' }, props.children);
    }
  };
});

vi.mock('@dnd-kit/sortable', () => ({
  sortableKeyboardCoordinates: 'keyboard-coordinates',
  verticalListSortingStrategy: 'vertical-strategy',
  SortableContext: (props: Record<string, unknown> & { children: React.ReactNode }) => {
    mocks.sortableProps = props;
    return React.createElement('div', { 'data-testid': 'sortable-context' }, props.children);
  }
}));

import { AggregationBuilderView } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.view';
import { QUICK_START_TEMPLATES } from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';

const stage = (id: string, enabled = true): PipelineStage => ({
  id,
  operator: '$match',
  body: '{}',
  enabled,
  collapsed: false
});

function makeController(
  overrides: Partial<AggregationBuilderController> = {}
): AggregationBuilderController {
  return {
    collectionName: 'orders',
    relationshipHints: [],
    onCollectionChange: vi.fn(),
    collectionOptions: [],
    stages: [],
    stageIds: [],
    enabledCount: 0,
    onAddStage: vi.fn(() => 'added-stage'),
    onAddStageAt: vi.fn(),
    onUpdateStage: vi.fn(),
    onRemoveStage: vi.fn(),
    onDuplicateStage: vi.fn(),
    onMoveStage: vi.fn(),
    onDragEnd: vi.fn(),
    onCollapseAll: vi.fn(),
    onExpandAll: vi.fn(),
    onEnableAll: vi.fn(),
    onDisableAll: vi.fn(),
    onClearAll: vi.fn(),
    canUndo: false,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    fieldPaths: ['fallback'],
    fieldPathsPerStage: [],
    enumValues: new Map(),
    indexedFields: new Set(),
    collectionIndexes: [],
    dbSchemas: [],
    previewResults: {},
    previewLoadingId: null,
    isPreviewRunning: false,
    onRunToStage: vi.fn(),
    onStopPreview: vi.fn(),
    onOpenStageInNewTab: vi.fn(),
    autoPreview: false,
    onAutoPreviewToggle: vi.fn(),
    sampleLimit: true,
    onSampleLimitToggle: vi.fn(),
    showCodePanel: false,
    onCodePanelToggle: vi.fn(),
    codePanelSize: 30,
    onCodePanelResize: vi.fn(),
    codePanelCode: "db.collection('orders').aggregate([])",
    onCopyCode: vi.fn(),
    unreadableCode: null,
    stageSearch: '',
    onStageSearchChange: vi.fn(),
    matchingStageIds: null,
    isWriteProtected: false,
    hasDestructiveStages: false,
    serverVersion: '8.0.0',
    onEditAsCode: vi.fn(),
    onApplyTemplate: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSmall = false;
  mocks.selects = [];
  mocks.addMenus = [];
  mocks.stageCards = [];
  mocks.dndProps = null;
  mocks.sortableProps = null;
  mocks.code = null;
});

/** Opens the header's `⋯` menu and picks one of its items by name. */
function pickPipelineAction(name: string) {
  fireEvent.click(screen.getByTestId('agg-pipeline-menu'));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

const previewSwitch = (testId: string) => within(screen.getByTestId(testId)).getByRole('switch');

describe('AggregationBuilderView', () => {
  it('wires the empty state, plain collection input, header, and templates', () => {
    const controller = makeController();
    render(<AggregationBuilderView controller={controller} />);

    expect(screen.getByText('Collection')).toBeInTheDocument();
    // No stages: no count, and no pipeline menu to act on them.
    expect(screen.queryByTestId('agg-stage-count')).toBeNull();
    expect(screen.queryByTestId('agg-pipeline-menu')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('collection name'), {
      target: { value: 'users' }
    });
    expect(controller.onCollectionChange).toHaveBeenCalledWith('users');

    expect(screen.getByTestId('agg-undo-btn')).toBeDisabled();
    expect(screen.getByTestId('agg-redo-btn')).toBeDisabled();

    // The preview button says both states; its popover holds the two switches.
    expect(screen.getByTestId('agg-preview-settings')).toHaveTextContent('Cap 20');
    fireEvent.click(screen.getByTestId('agg-preview-settings'));
    // Portaled, so the builder's `overflow-hidden` cannot cut it off when the header wraps.
    const settings = screen.getByRole('dialog', { name: 'Preview settings' });
    expect(settings.parentElement).toBe(document.body);
    expect(settings).toHaveClass('fixed');
    fireEvent.click(previewSwitch('agg-output-cap-switch'));
    fireEvent.click(previewSwitch('agg-auto-preview-switch'));
    fireEvent.click(screen.getByTestId('agg-code-toggle'));
    expect(controller.onSampleLimitToggle).toHaveBeenCalledOnce();
    expect(controller.onAutoPreviewToggle).toHaveBeenCalledOnce();
    expect(controller.onCodePanelToggle).toHaveBeenCalledOnce();
    // The mode switch is the tab toolbar's alone.
    expect(screen.queryByTitle('Switch to code editor')).toBeNull();

    // `agg-add-stage-btn`, not the mock's `add-primary` fallback: the empty state's menu is given
    // the same test id as the icon button that replaces it once a stage exists. Only one of the
    // two is ever rendered, so one name covers "the control that adds a stage" in both states.
    fireEvent.click(screen.getByTestId('agg-add-stage-btn'));
    expect(controller.onAddStage).toHaveBeenCalledWith('$match');
    expect(mocks.addMenus[0]).toMatchObject({
      variant: 'primary',
      isWriteProtected: false,
      serverVersion: '8.0.0',
      'data-testid': 'agg-add-stage-btn'
    });

    expect(screen.getByRole('heading', { name: 'Build a pipeline on orders' })).toBeInTheDocument();
    // Each quick start shows its stage chain, so it can be compared before it is applied.
    const list = screen.getByRole('list', { name: 'Quick starts' });
    expect(within(list).getAllByRole('button')).toHaveLength(QUICK_START_TEMPLATES.length);
    const first = QUICK_START_TEMPLATES[0]!;
    const firstTemplate = screen.getByTestId('agg-template-0');
    expect(firstTemplate).toHaveTextContent(first.label);
    expect(firstTemplate).toHaveTextContent(first.stages.map((s) => s.operator).join(' → '));
    fireEvent.click(firstTemplate);
    expect(controller.onApplyTemplate).toHaveBeenCalledWith(first.stages);
  });

  /**
   * The empty state's trigger goes away when the stage list replaces it, so the new stage's editor
   * takes the focus instead of letting it fall to the document.
   */
  it("gives the focus to the first stage's editor, not to the trigger that goes away", () => {
    const empty = makeController();
    const { rerender } = render(<AggregationBuilderView controller={empty} />);
    expect(mocks.addMenus.at(-1)).toMatchObject({ variant: 'primary', returnFocus: false });
    fireEvent.click(screen.getByTestId('agg-add-stage-btn'));
    expect(empty.onAddStage).toHaveBeenCalledWith('$match');

    const one = makeController({ stages: [stage('added-stage')], stageIds: ['added-stage'] });
    rerender(<AggregationBuilderView controller={one} />);
    expect(mocks.stageCards.at(-1)).toMatchObject({ index: 0, autoFocusEditor: true });
    // The row at the end of the list keeps its trigger, so it gives the focus back to it.
    expect(mocks.addMenus.at(-1)).toMatchObject({ variant: 'row' });
    expect(mocks.addMenus.at(-1)!.returnFocus).toBeUndefined();

    // Once the editor has the focus, a remount of it does not take the focus again.
    act(() => mocks.stageCards.at(-1)!.onEditorAutoFocus!());
    expect(mocks.stageCards.at(-1)).toMatchObject({ index: 0, autoFocusEditor: false });
  });

  it('shows a template this server cannot run, says why, and will not apply it', () => {
    const controller = makeController({ serverVersion: '4.2.0' });
    render(<AggregationBuilderView controller={controller} />);
    const timeSeries = QUICK_START_TEMPLATES.findIndex((t) =>
      t.stages.some((s) => s.operator === '$setWindowFields')
    );
    const row = screen.getByTestId(`agg-template-${timeSeries}`);
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent(
      'Needs MongoDB 5.0 for $setWindowFields. This server runs 4.2.0.'
    );
    fireEvent.click(row);
    expect(controller.onApplyTemplate).not.toHaveBeenCalled();
    // The rest still apply.
    fireEvent.click(screen.getByTestId('agg-template-0'));
    expect(controller.onApplyTemplate).toHaveBeenCalledOnce();
  });

  it('renders accessible collection selection and compact write-protected state', () => {
    mocks.isSmall = true;
    const controller = makeController({
      collectionOptions: [
        { value: 'orders', label: 'Orders' },
        { value: 'users', label: 'Users' }
      ],
      stages: [stage('one')],
      stageIds: ['one'],
      enabledCount: 1,
      hasDestructiveStages: true,
      isWriteProtected: true,
      showCodePanel: true
    });
    const { rerender } = render(<AggregationBuilderView controller={controller} />);

    expect(screen.queryByText('Collection')).not.toBeInTheDocument();
    expect(screen.queryByTestId('agg-stage-count')).toBeNull();
    expect(screen.getByText('Protected')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Collection' }), {
      target: { value: 'users' }
    });
    expect(controller.onCollectionChange).toHaveBeenCalledWith('users');
    /**
     * Too narrow for two columns, the code panel takes the builder's place, with a way back. The
     * toggle stays enabled, so the generated code can always be seen.
     */
    const codeToggle = screen.getByTestId('agg-code-toggle');
    expect(codeToggle).toBeEnabled();
    expect(codeToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('code-preview')).toBeInTheDocument();
    expect(screen.queryByTestId('agg-stage-outline')).toBeNull();
    fireEvent.click(screen.getByTestId('agg-code-back'));
    expect(controller.onCodePanelToggle).toHaveBeenCalledOnce();
    // Compact drops the preview button's words and keeps its name.
    expect(screen.getByTestId('agg-preview-settings')).not.toHaveTextContent('Cap 20');
    expect(screen.getByTestId('agg-preview-settings')).toHaveAccessibleName(
      'Preview settings, Cap 20'
    );

    rerender(<AggregationBuilderView controller={makeController()} />);
    // The width sits on the wrapper for both branches: `Input` and `Select` each render the
    // field inside a `w-full` div, so a width on the field itself would not narrow the column.
    expect(screen.getByPlaceholderText('collection name').parentElement).toHaveClass('w-[120px]');

    mocks.isSmall = false;
    rerender(<AggregationBuilderView controller={controller} />);
    expect(screen.getByRole('combobox', { name: 'Collection' }).parentElement).toHaveClass(
      'w-[180px]'
    );
    expect(screen.getByText('Write-protected')).toBeInTheDocument();
    // …and at full width the same toggle is live and shows its state.
    expect(screen.getByTestId('agg-code-toggle')).toBeEnabled();
    expect(screen.getByTestId('agg-code-toggle')).toHaveAttribute('aria-pressed', 'true');
  });

  it('wires populated stages, DnD, connectors, previews, and bulk actions', () => {
    const stages = [stage('one'), stage('two')];
    const preview = { success: true, data: [{ count: 2 }] };
    const controller = makeController({
      stages,
      stageIds: ['one', 'two'],
      enabledCount: 2,
      canUndo: true,
      canRedo: true,
      fieldPaths: ['fallback'],
      fieldPathsPerStage: [['first-only']],
      previewResults: { one: preview },
      previewLoadingId: 'two',
      isPreviewRunning: true,
      matchingStageIds: new Set(['one'])
    });
    const { rerender } = render(<AggregationBuilderView controller={controller} />);

    expect(screen.getByTestId('agg-stage-count')).toHaveTextContent('2 stages');
    fireEvent.click(screen.getByTestId('agg-undo-btn'));
    fireEvent.click(screen.getByTestId('agg-redo-btn'));
    pickPipelineAction('Expand All Stages');
    pickPipelineAction('Collapse All Stages');
    pickPipelineAction('Skip All Stages');
    pickPipelineAction('Clear Pipeline');
    expect(controller.onUndo).toHaveBeenCalledOnce();
    expect(controller.onRedo).toHaveBeenCalledOnce();
    expect(controller.onExpandAll).toHaveBeenCalledOnce();
    expect(controller.onCollapseAll).toHaveBeenCalledOnce();
    expect(controller.onDisableAll).toHaveBeenCalledOnce();
    expect(controller.onClearAll).toHaveBeenCalledOnce();

    expect(mocks.dndProps).toMatchObject({ collisionDetection: 'closest-center' });
    expect(mocks.sortableProps).toMatchObject({
      items: ['one', 'two'],
      strategy: 'vertical-strategy'
    });
    (mocks.dndProps!['onDragEnd'] as (event: unknown) => void)({ active: { id: 'one' } });
    expect(controller.onDragEnd).toHaveBeenCalledOnce();

    expect(mocks.stageCards).toHaveLength(2);
    expect(mocks.stageCards[0]).toMatchObject({
      stage: stages[0],
      index: 0,
      totalStages: 2,
      fieldPaths: ['first-only'],
      previewResult: preview,
      isPreviewLoading: false,
      isCompact: false
    });
    expect(mocks.stageCards[1]).toMatchObject({
      fieldPaths: ['fallback'],
      isPreviewLoading: true
    });
    // A filter marks its matches and leaves the rest readable, not dimmed to 30%.
    expect(mocks.stageCards[0]).toMatchObject({ isFilterMatch: true });
    expect(mocks.stageCards[1]).toMatchObject({ isFilterMatch: false });
    expect(screen.getByTestId('agg-stage-1')).not.toHaveStyle({ opacity: '0.3' });

    // One surface for the rows, and no connector rows between them: inserting is on each row's
    // own menu, so the card is handed the insert callback.
    expect(screen.getByTestId('agg-stage-outline')).toBeInTheDocument();
    expect(screen.queryByTestId('add-inline')).toBeNull();
    expect(mocks.stageCards[0]).toMatchObject({
      onAddStageAt: controller.onAddStageAt,
      serverVersion: '8.0.0'
    });
    fireEvent.click(screen.getByTestId('agg-add-stage-btn'));
    expect(controller.onAddStage).toHaveBeenCalledWith('$match');
    expect(mocks.addMenus.at(-1)).toMatchObject({ variant: 'row' });

    const partly = makeController({ stages, stageIds: ['one', 'two'], enabledCount: 1 });
    rerender(<AggregationBuilderView controller={partly} />);
    expect(screen.getByTestId('agg-stage-count')).toHaveTextContent('1 enabled · 1 skipped');
    pickPipelineAction('Include All Stages');
    expect(partly.onEnableAll).toHaveBeenCalledOnce();
  });

  it('wires stage search and the generated-code panel', () => {
    const stages = [stage('one'), stage('two'), stage('three'), stage('four')];
    const controller = makeController({
      stages,
      stageIds: stages.map((item) => item.id),
      enabledCount: 3
    });
    const { rerender } = render(<AggregationBuilderView controller={controller} />);

    expect(screen.queryByLabelText('Filter stages')).toBeNull();
    pickPipelineAction('Filter Stages');
    fireEvent.change(screen.getByLabelText('Filter stages'), { target: { value: 'group' } });
    expect(controller.onStageSearchChange).toHaveBeenCalledWith('group');

    const searched = makeController({
      stages,
      stageIds: stages.map((item) => item.id),
      enabledCount: 3,
      stageSearch: 'match',
      matchingStageIds: new Set(['one']),
      showCodePanel: true,
      codePanelCode: 'generated pipeline'
    });
    rerender(<AggregationBuilderView controller={searched} />);

    expect(screen.getByText('1 of 4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(searched.onStageSearchChange).toHaveBeenCalledWith('');
    // Clearing closes the field, rather than an empty term unmounting it mid-edit.
    expect(screen.queryByLabelText('Filter stages')).toBeNull();

    expect(screen.getByTestId('code-preview')).toHaveTextContent('generated pipeline');
    expect(mocks.code).toBe('generated pipeline');
    fireEvent.click(screen.getByTestId('agg-code-copy'));
    expect(searched.onCopyCode).toHaveBeenCalledOnce();
  });

  it('names the code the first edit replaces, with a way back to the code editor', () => {
    const { rerender } = render(<AggregationBuilderView controller={makeController()} />);
    expect(screen.queryByTestId('agg-unreadable-code')).toBeNull();

    const controller = makeController({ unreadableCode: "db.collection('orders').find({})\n" });
    rerender(<AggregationBuilderView controller={controller} />);
    const notice = screen.getByTestId('agg-unreadable-code');
    expect(notice).toHaveTextContent("The builder cannot read this tab's code.");
    expect(notice).toHaveTextContent('Your first edit here replaces it');
    expect(within(notice).getByText("db.collection('orders').find({})")).toBeInTheDocument();
    fireEvent.click(within(notice).getByRole('button', { name: 'Back to Code Editor' }));
    expect(controller.onEditAsCode).toHaveBeenCalledOnce();
  });
});
