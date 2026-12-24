import {
  type PreviewResult,
  StagePreview
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stagePreview';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const success = (data: unknown[], extra: Partial<PreviewResult> = {}): PreviewResult =>
  ({ success: true, data, ...extra }) as PreviewResult;

describe('StagePreview', () => {
  it('offers Open in new tab beside the documents, and the bar still folds them', () => {
    const onOpenInNewTab = vi.fn();
    render(
      <StagePreview
        result={success([{ a: 1 }])}
        isLoading={false}
        onOpenInNewTab={onOpenInNewTab}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Open in new tab/ }));
    expect(onOpenInNewTab).toHaveBeenCalledTimes(1);
    // The action is its own button: the fold toggle did not take the click.
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument();
    expect(screen.queryByText(/Open in results/)).toBeNull();
  });

  it('offers no Open in new tab without the callback, nor on an empty or failed answer', () => {
    // With the callback and documents the button is there, so each absence below is the guard's.
    const { rerender } = render(
      <StagePreview result={success([{ a: 1 }])} isLoading={false} onOpenInNewTab={vi.fn()} />
    );
    expect(screen.getByTestId('stage-preview-open-tab')).toBeInTheDocument();
    rerender(<StagePreview result={success([{ a: 1 }])} isLoading={false} />);
    expect(screen.queryByTestId('stage-preview-open-tab')).toBeNull();
    rerender(<StagePreview result={success([])} isLoading={false} onOpenInNewTab={vi.fn()} />);
    expect(screen.queryByTestId('stage-preview-open-tab')).toBeNull();
    rerender(
      <StagePreview
        result={{ success: false, error: 'boom' }}
        isLoading={false}
        onOpenInNewTab={vi.fn()}
      />
    );
    expect(screen.queryByTestId('stage-preview-open-tab')).toBeNull();
  });

  it('renders nothing until a result arrives or a run starts', () => {
    const { container } = render(<StagePreview isLoading={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the spinner while the first run runs', () => {
    render(<StagePreview isLoading />);
    expect(screen.getByText('Running pipeline...')).toBeInTheDocument();
  });

  it('keeps the last answer on screen through a rerun, with the documents it opened', () => {
    // A rerun must not replace the preview with the spinner and close every open node.
    const { rerender } = render(
      <StagePreview result={success([{ name: 'Ada', tags: ['x'] }])} isLoading={false} />
    );
    fireEvent.click(screen.getByTestId('stage-preview-doc-0'));
    expect(screen.getByTestId('stage-preview-row-tags')).toBeInTheDocument();

    rerender(<StagePreview result={success([{ name: 'Ada', tags: ['x'] }])} isLoading />);
    expect(screen.queryByText('Running pipeline...')).toBeNull();
    expect(screen.getByTestId('stage-preview-running')).toHaveTextContent('Running again');
    expect(screen.getByTestId('stage-preview-row-tags')).toBeInTheDocument();

    rerender(<StagePreview result={success([{ name: 'Grace', tags: [] }])} isLoading={false} />);
    expect(screen.queryByTestId('stage-preview-running')).toBeNull();
    expect(screen.getByTestId('stage-preview-row-tags')).toBeInTheDocument();
    expect(screen.getByText(/Grace/)).toBeInTheDocument();
  });

  it('says a rerun runs over a failed or an empty answer too', () => {
    const { rerender } = render(
      <StagePreview result={{ success: false, error: 'boom' }} isLoading />
    );
    expect(screen.getByTestId('stage-preview-running')).toBeInTheDocument();
    rerender(<StagePreview result={success([])} isLoading />);
    expect(screen.getByText(/No documents returned/)).toBeInTheDocument();
    expect(screen.getByTestId('stage-preview-running')).toBeInTheDocument();
  });

  it('renders the stage error, falling back when the executor gave no message', () => {
    const { unmount } = render(
      <StagePreview
        result={{ success: false, error: 'unknown operator $bogus' }}
        isLoading={false}
      />
    );
    expect(screen.getByText('unknown operator $bogus')).toBeInTheDocument();
    expect(screen.getByText('Stage failed')).toBeInTheDocument();

    unmount();
    render(<StagePreview result={{ success: false }} isLoading={false} />);
    expect(screen.getByText('Unknown error')).toBeInTheDocument();
  });

  it('leads with the root cause and keeps the wrapped original one click away', () => {
    const error =
      'PlanExecutor error during aggregation :: caused by :: $add only supports numeric or date types, not string';
    render(<StagePreview result={{ success: false, error }} isLoading={false} />);

    expect(
      screen.getByText('$add only supports numeric or date types, not string')
    ).toBeInTheDocument();
    expect(screen.queryByText(error)).toBeNull();

    const toggle = screen.getByRole('button', { name: 'Full message' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByText(error)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hide full message' }));
    expect(screen.queryByText(error)).toBeNull();
  });

  it('badges the error class and advises on the cases it recognises', () => {
    const { unmount } = render(
      <StagePreview
        result={{ success: false, error: "SyntaxError: Unexpected token '}'" }}
        isLoading={false}
      />
    );
    expect(screen.getByText('Stage body is invalid')).toBeInTheDocument();
    expect(screen.getByText('SyntaxError')).toBeInTheDocument();
    // No chain, so nothing is hidden and there is nothing to reveal.
    expect(screen.queryByRole('button', { name: 'Full message' })).toBeNull();

    unmount();
    render(
      <StagePreview
        result={{ success: false, error: "Unrecognized pipeline stage name: '$grup'" }}
        isLoading={false}
      />
    );
    expect(
      screen.getByText('$grup is not a pipeline stage. Did you mean $group?')
    ).toBeInTheDocument();
  });

  it('reads a cancelled preview as cancelled', () => {
    render(
      <StagePreview result={{ success: false, error: 'Operation cancelled' }} isLoading={false} />
    );

    expect(screen.getByText('Preview cancelled')).toBeInTheDocument();
  });

  it('copies the whole original message, chain included', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    // happy-dom's `navigator.clipboard` is a getter, so it is stubbed rather than assigned.
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as never);
    const error =
      'Invalid $project :: caused by :: FieldPath cannot be constructed with empty string';

    render(<StagePreview result={{ success: false, error }} isLoading={false} />);
    fireEvent.click(screen.getByTitle('Copy the full message'));

    expect(writeText).toHaveBeenCalledWith(error);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('reports an empty pipeline result, including a success with no data array', () => {
    const { unmount } = render(<StagePreview result={success([])} isLoading={false} />);
    expect(screen.getByText('No documents returned')).toBeInTheDocument();

    unmount();
    render(<StagePreview result={{ success: true }} isLoading={false} />);
    expect(screen.getByText('No documents returned')).toBeInTheDocument();
  });

  it('summarises the returned documents and singularises a single doc', () => {
    const { unmount } = render(
      <StagePreview
        result={success([{ a: 1 }, { a: 2 }], { executionTimeMs: 42 })}
        isLoading={false}
      />
    );
    expect(screen.getByText('2 docs')).toBeInTheDocument();
    expect(screen.getByText('42ms')).toBeInTheDocument();

    unmount();
    render(<StagePreview result={success([{ a: 1 }])} isLoading={false} />);
    expect(screen.getByText('1 doc')).toBeInTheDocument();
    expect(screen.queryByText(/ms$/)).toBeNull();
  });

  it('says a preview is out of date in each of its three states, and only when told', () => {
    const { unmount, rerender } = render(
      <StagePreview result={success([{ a: 1 }])} isLoading={false} />
    );
    expect(screen.queryByTestId('stage-preview-stale')).toBeNull();

    rerender(<StagePreview result={success([{ a: 1 }])} isLoading={false} stale />);
    expect(screen.getByTestId('stage-preview-stale')).toHaveTextContent('Out of date');

    rerender(<StagePreview result={success([])} isLoading={false} stale />);
    expect(screen.getByTestId('stage-preview-stale')).toBeInTheDocument();

    rerender(<StagePreview result={{ success: false, error: 'boom' }} isLoading={false} stale />);
    expect(screen.getByTestId('stage-preview-stale')).toBeInTheDocument();
    unmount();
  });

  it('points at the earlier stage a failure names', () => {
    render(
      <StagePreview
        result={{
          success: false,
          error: "$group the field 'total' must be an accumulator object",
          namedStage: { index: 1, operator: '$group' }
        }}
        isLoading={false}
      />
    );
    expect(screen.getByTestId('stage-error-named-stage')).toHaveTextContent(
      'The message names $group, which is stage 2.'
    );
  });

  it('collapses and re-expands the document list from the stats bar', () => {
    render(<StagePreview result={success([{ name: 'Ada' }])} isLoading={false} />);

    const statsBar = screen.getByText('1 doc').closest('button')!;
    expect(screen.getByText('[0]')).toBeInTheDocument();

    fireEvent.mouseEnter(statsBar);
    fireEvent.click(statsBar);
    expect(screen.queryByText('[0]')).toBeNull();

    fireEvent.mouseLeave(statsBar);
    fireEvent.click(statsBar);
    expect(screen.getByText('[0]')).toBeInTheDocument();
  });

  it('previews a collapsed document and swaps to a field count once expanded', () => {
    render(
      <StagePreview
        result={success([{ _id: { $oid: 'a'.repeat(24) }, name: 'Ada', age: 36 }])}
        isLoading={false}
      />
    );

    // `_id` is skipped by the preview builder, so only the two real fields show.
    expect(screen.getByText('name: Ada · age: 36')).toBeInTheDocument();

    const row = screen.getByRole('button', { name: /\[0\]/ });
    fireEvent.mouseEnter(row);
    fireEvent.click(row);

    expect(screen.getByText('{3 fields}')).toBeInTheDocument();
    expect(screen.getByText('name')).toBeInTheDocument();
    fireEvent.mouseLeave(row);
  });

  it('expands nested objects and arrays, and treats Extended JSON as a leaf', () => {
    render(
      <StagePreview
        result={success([
          {
            _id: { $oid: 'b'.repeat(24) },
            tags: ['red', 'blue'],
            meta: { source: 'import' }
          }
        ])}
        isLoading={false}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /\[0\]/ }));

    // The ObjectId renders as a leaf value with its type badge, not an expandable node.
    expect(screen.getByText('ObjectId')).toBeInTheDocument();
    expect(screen.getByText(`"${'b'.repeat(24)}"`)).toBeInTheDocument();

    // Array summary, then its items keyed by index.
    expect(screen.getByText('[2]')).toBeInTheDocument();
    // Real <button>s, not `div role="button"`. The hover restyle is a `hover:` class, so no mouse
    // events are needed.
    const tagsRow = screen.getByText('tags').closest('button')!;
    expect(tagsRow).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(tagsRow);
    expect(tagsRow).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText('"red"')).toBeInTheDocument();

    // A leaf row is not a control at all: nothing to expand, so no button.
    expect(screen.getByText('ObjectId').closest('button')).toBeNull();

    // Object summary, then its single key.
    expect(screen.getByText('{1}')).toBeInTheDocument();
    fireEvent.click(screen.getByText('meta').closest('button')!);
    expect(screen.getByText('source')).toBeInTheDocument();
    expect(screen.getByText('"import"')).toBeInTheDocument();
  });

  it('caps the tree at ten documents and says how many were withheld', () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ i }));
    render(<StagePreview result={success(docs)} isLoading={false} />);

    expect(screen.getByText('12 docs')).toBeInTheDocument();
    expect(screen.getByText('[9]')).toBeInTheDocument();
    expect(screen.queryByText('[10]')).toBeNull();
    expect(screen.getByText('Showing 10 of 12 documents')).toBeInTheDocument();

    // The cap notice belongs to the tree, so it collapses with it.
    fireEvent.click(screen.getByText('12 docs').closest('button')!);
    expect(screen.queryByText('Showing 10 of 12 documents')).toBeNull();
  });
});
