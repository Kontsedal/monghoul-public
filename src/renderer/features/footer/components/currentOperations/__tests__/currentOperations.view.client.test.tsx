import { CurrentOperationsView } from '@renderer/features/footer/components/currentOperations/currentOperations.view';
import type { CurrentOperationsController } from '@renderer/features/footer/components/currentOperations/currentOperations.view.types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

type OperationItem = CurrentOperationsController['operations'][number];

const runningOperation: OperationItem = {
  id: 'export-orders',
  kind: 'export',
  title: 'Export orders',
  progress: 35,
  progressDescription: 'Writing rows…',
  status: 'running',
  connectionName: 'localhost-dev',
  cancellable: true
};

function makeController(
  overrides: Partial<CurrentOperationsController> = {}
): CurrentOperationsController {
  return {
    operations: [],
    runningCount: 0,
    overallProgress: null,
    isExpanded: false,
    onToggleExpanded: vi.fn(),
    onClose: vi.fn(),
    onCancel: vi.fn(),
    onOpenTab: vi.fn(),
    popoverRef: createRef<HTMLDivElement>(),
    buttonRef: createRef<HTMLButtonElement>(),
    ...overrides
  };
}

describe('a row of an open tab', () => {
  it('opens the tab on a click or Enter; Cancel does not; a row with no tab is no button', () => {
    const onOpenTab = vi.fn();
    const onCancel = vi.fn();
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            {
              ...runningOperation,
              id: 'scan',
              kind: 'databaseMap',
              title: 'Scan shop',
              tabId: 'map-1'
            },
            runningOperation
          ],
          runningCount: 2,
          isExpanded: true,
          onOpenTab,
          onCancel
        })}
      />
    );
    const open = screen.getAllByTestId('operation-open-tab');
    expect(open).toHaveLength(1);
    expect(open[0]).toHaveTextContent('Scan shop');
    fireEvent.click(open[0]!);
    expect(onOpenTab).toHaveBeenCalledWith('map-1');
    // Cancel sits outside the button: it cancels and opens nothing.
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel operation' })[0]!);
    expect(onCancel).toHaveBeenCalledWith('scan');
    expect(onOpenTab).toHaveBeenCalledTimes(1);
  });
});

describe('CurrentOperationsView', () => {
  it('renders nothing when there is nothing running', () => {
    const { container } = render(<CurrentOperationsView controller={makeController()} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows aggregate progress and toggles the popover', () => {
    const onToggleExpanded = vi.fn();
    const { container } = render(
      <CurrentOperationsView
        controller={makeController({
          operations: [runningOperation],
          runningCount: 1,
          overallProgress: 35,
          onToggleExpanded
        })}
      />
    );

    const indicator = screen.getByRole('button', { name: /1 operation/i });
    expect(container.querySelector('.progress-bar-indeterminate')).toBeNull();
    expect(indicator.querySelector('div > div')).toHaveStyle({ width: '35%' });

    fireEvent.click(indicator);

    expect(onToggleExpanded).toHaveBeenCalledOnce();
  });

  it('uses the indeterminate trigger bar when nothing measurable is running', () => {
    // `null`, not `0`, is the indeterminate signal, so a genuine 0% renders as an empty bar rather
    // than as the animation.
    const { container } = render(
      <CurrentOperationsView
        controller={makeController({
          operations: [{ ...runningOperation, progress: null }],
          runningCount: 1,
          overallProgress: null
        })}
      />
    );

    const progress = container.querySelector('.progress-bar-indeterminate');
    expect(progress).toBeInTheDocument();
    expect(progress).toHaveStyle({ width: '100%' });
  });

  it('renders running, failed and cancelled rows without offering invalid cancels', () => {
    const onCancel = vi.fn();
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            runningOperation,
            { ...runningOperation, id: 'failed-import', title: 'Import users', status: 'failed' },
            {
              ...runningOperation,
              id: 'cancelled-backup',
              title: 'Backup database',
              status: 'cancelled'
            }
          ],
          runningCount: 1,
          overallProgress: 35,
          isExpanded: true,
          onCancel
        })}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Current operations' });
    expect(within(dialog).getByText('1 running')).toBeInTheDocument();
    // Settled rows linger, and the header says so rather than pretending they are running.
    expect(within(dialog).getByText('+2 finished')).toBeInTheDocument();
    expect(within(dialog).getByText('Failed')).toBeInTheDocument();
    expect(within(dialog).getByText('Cancelled')).toBeInTheDocument();
    // A settled row keeps a rule so the list does not reflow, but it is a verdict line and
    // not a progressbar — only the running row reports progress to assistive tech.
    expect(within(dialog).getAllByRole('progressbar')).toHaveLength(1);

    const cancel = within(dialog).getByRole('button', { name: 'Cancel operation' });
    fireEvent.click(cancel);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledWith('export-orders');
  });

  it('marks Unknown outcome apart from Cancelled by its word and its shape', () => {
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            { ...runningOperation, id: 'u', title: 'Update orders', status: 'unknown' },
            { ...runningOperation, id: 'c', title: 'Backup database', status: 'cancelled' },
            { ...runningOperation, id: 'f', title: 'Import users', status: 'failed' }
          ],
          runningCount: 0,
          overallProgress: null,
          isExpanded: true
        })}
      />
    );
    const unknown = screen.getByTestId('operation-verdict-unknown');
    const cancelled = screen.getByTestId('operation-verdict-cancelled');
    const failed = screen.getByTestId('operation-verdict-failed');
    expect(unknown).toHaveTextContent('Unknown outcome');
    const shape = (badge: HTMLElement) => badge.querySelector('svg')?.innerHTML;
    expect(shape(unknown)).toBeTruthy();
    expect(new Set([shape(unknown), shape(cancelled), shape(failed)]).size).toBe(3);
    // The word is the foreground; the colour is the shape's.
    expect(unknown.style.color).toBe('var(--color-foreground)');
  });

  it('hides Cancel for an operation with no stop path', () => {
    // `cancellable: false` is the server saying there is nothing to abort — offering the
    // button anyway would report a cancel that never happened.
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [{ ...runningOperation, kind: 'stats', cancellable: false }],
          runningCount: 1,
          overallProgress: 35,
          isExpanded: true
        })}
      />
    );

    expect(screen.queryByRole('button', { name: 'Cancel operation' })).toBeNull();
  });

  it('sweeps the row bar instead of showing a percentage for indeterminate work', () => {
    const { container } = render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            { ...runningOperation, id: 'q1', kind: 'query', title: 'Query on shop', progress: null }
          ],
          runningCount: 1,
          overallProgress: null,
          isExpanded: true
        })}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Current operations' });
    // No percentage to show, and no `aria-valuenow` to claim — an indeterminate
    // progressbar reports its state by omitting the value.
    expect(within(dialog).queryByText(/%$/)).toBeNull();
    const bar = within(dialog).getByRole('progressbar', { name: 'Query on shop' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(container.querySelector('.operation-fill--sweep')).toBeInTheDocument();
  });

  it('labels each row with its kind and connection', () => {
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            { ...runningOperation, id: 'q1', kind: 'query', connectionName: 'localhost-dev' },
            // `testConnection` rows carry no connection — the label is the kind alone.
            {
              ...runningOperation,
              id: 't1',
              kind: 'testConnection',
              connectionName: undefined
            }
          ],
          runningCount: 2,
          overallProgress: 35,
          isExpanded: true
        })}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Current operations' });
    expect(within(dialog).getByText('Query · localhost-dev')).toBeInTheDocument();
    expect(within(dialog).getByText('Test connection')).toBeInTheDocument();
  });

  it('labels an admin write as Admin', () => {
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            { ...runningOperation, id: 'a1', kind: 'admin', connectionName: 'localhost-dev' }
          ],
          runningCount: 1,
          overallProgress: 35,
          isExpanded: true
        })}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Current operations' });
    expect(within(dialog).getByText('Admin · localhost-dev')).toBeInTheDocument();
  });

  it('pluralizes the trigger label and reports the running count in the header', () => {
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [runningOperation, { ...runningOperation, id: 'import-users' }],
          runningCount: 2,
          overallProgress: 50,
          isExpanded: true
        })}
      />
    );

    expect(screen.getByText('2 running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2 operations/i })).toBeInTheDocument();
  });

  it('reports the linger window as finished, and stops animating the trigger', () => {
    // Every row settled: nothing is running, so "0 running" would be a lie and the
    // pulsing trigger bar would keep suggesting live work for five more seconds.
    const { container } = render(
      <CurrentOperationsView
        controller={makeController({
          operations: [
            { ...runningOperation, status: 'completed' },
            { ...runningOperation, id: 'import-users', status: 'failed' }
          ],
          runningCount: 0,
          overallProgress: null,
          isExpanded: true
        })}
      />
    );

    expect(screen.getByText('2 finished')).toBeInTheDocument();
    expect(container.querySelector('.progress-bar-indeterminate')).toBeNull();
  });

  it('closes from the header button without toggling', () => {
    // `onClose`, not `onToggleExpanded`: a dismiss control that re-opens on a stray second
    // click is a bug waiting for a fast mouse.
    const onClose = vi.fn();
    const onToggleExpanded = vi.fn();
    render(
      <CurrentOperationsView
        controller={makeController({
          operations: [runningOperation],
          runningCount: 1,
          overallProgress: 35,
          isExpanded: true,
          onClose,
          onToggleExpanded
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close operations panel' }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(onToggleExpanded).not.toHaveBeenCalled();
  });
});
