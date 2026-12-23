import type { ChartViewController } from '@renderer/results/views/chartView/chartView.view.types';
import { profileResult } from '@shared/chart/chartProfile';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface EditorProbeProps {
  api: unknown;
}

interface DisplayProbeProps {
  data: Record<string, unknown>[];
  config: unknown;
  fieldKinds: unknown;
  profile: unknown;
  rounding: unknown;
  onEdit: () => void;
  isSmall: boolean;
}

const mocks = vi.hoisted(() => ({
  editorProps: null as EditorProbeProps | null,
  displayProps: null as DisplayProbeProps | null
}));

vi.mock('@renderer/results/views/chartView/components/chartEditor', () => ({
  ChartEditor: (props: EditorProbeProps) => {
    mocks.editorProps = props;
    return React.createElement('div', { 'data-testid': 'chart-editor' });
  }
}));

vi.mock('@renderer/results/views/chartView/components/chartDisplay', () => ({
  ChartDisplay: (props: DisplayProbeProps) => {
    mocks.displayProps = props;
    return React.createElement(
      'button',
      { type: 'button', 'data-testid': 'chart-display', onClick: props.onEdit },
      'Edit chart'
    );
  }
}));

import { ChartViewView } from '@renderer/results/views/chartView/chartView.view';

const config = { chartType: 'bar', xAxisField: 'category', yAxisField: 'amount' } as never;
const ROWS = [{ category: 'A', amount: 10 }];
const PROFILE = profileResult(ROWS);

function makeController(overrides: Partial<ChartViewController> = {}): ChartViewController {
  return {
    isEditing: true,
    localConfig: undefined,
    editorApi: { id: 'editor' } as never,
    dataArray: ROWS,
    profile: PROFILE,
    fieldKinds: new Map(),
    rounding: null,
    onEdit: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.editorProps = null;
  mocks.displayProps = null;
});

describe('ChartViewView', () => {
  it('renders the empty state without constructing chart children', () => {
    render(<ChartViewView controller={makeController({ dataArray: [] })} />);

    expect(screen.getByText('No data to chart')).toBeInTheDocument();
    expect(screen.getByText(/Run a query that returns rows/)).toBeInTheDocument();
    expect(screen.queryByTestId('chart-editor')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-display')).not.toBeInTheDocument();
  });

  it('renders the editor on a fresh result, handing it its member', () => {
    const controller = makeController();
    render(<ChartViewView controller={controller} />);
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();
    expect(mocks.editorProps?.api).toBe(controller.editorApi);
  });

  it('renders the editor over a saved chart while editing', () => {
    render(<ChartViewView controller={makeController({ localConfig: config })} />);
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-display')).not.toBeInTheDocument();
  });

  it('renders a saved chart and routes editing', () => {
    const rounding = { fields: ['amount'], note: 'The chart rounds "amount".' };
    const controller = makeController({
      isEditing: false,
      localConfig: config,
      fieldKinds: new Map([['amount', { numericText: true }]]),
      rounding
    });
    render(<ChartViewView controller={controller} isSmall />);

    fireEvent.click(screen.getByTestId('chart-display'));
    expect(mocks.displayProps).toMatchObject({
      data: controller.dataArray,
      config,
      fieldKinds: controller.fieldKinds,
      profile: PROFILE,
      rounding,
      isSmall: true
    });
    expect(controller.onEdit).toHaveBeenCalledOnce();
  });
});
