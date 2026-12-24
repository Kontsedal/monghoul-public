import { AnchoredEditor } from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import { TextBoxField } from '@renderer/results/grid/anchoredEditor/layerFields';
import { InCellEditor } from '@renderer/results/grid/inCellEditor';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The hidden layer's way back, for every engine: a key in the field while the layer is hidden
 * asks the owner to reveal the anchor before the field acts on it. The field stops Enter and
 * Ctrl+Enter when it commits, so a bubbling handler never sees them, and Enter would save a
 * value the user could not see.
 */

const ANCHOR = { left: 0, top: 0, width: 120, height: 26 };

function setup(box: boolean, hidden = true) {
  const order: string[] = [];
  const onReveal = vi.fn(() => order.push('reveal'));
  const onCommit = vi.fn(() => order.push('commit'));
  render(
    <AnchoredEditor
      anchor={ANCHOR}
      hidden={hidden}
      hint="Enter saves."
      toolbar={null}
      onReveal={onReveal}
      field={() =>
        box ? (
          <TextBoxField value="a" ariaLabel="Edit name" onChange={vi.fn()} onCommit={onCommit} />
        ) : (
          <InCellEditor
            value="a"
            ariaLabel="Edit name"
            caret="end"
            onChange={vi.fn()}
            onCommit={onCommit}
            onCancel={vi.fn()}
            onGrow={vi.fn()}
          />
        )
      }
    />
  );
  return { order, onReveal, onCommit, field: screen.getByTestId('edit-value') };
}

describe('AnchoredEditor: a key in the hidden layer', () => {
  it('Enter in one line reveals the anchor, then commits', () => {
    const { order, field } = setup(false);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(order).toEqual(['reveal', 'commit']);
  });

  it('Ctrl+Enter in the text box reveals the anchor, then commits', () => {
    const { order, field } = setup(true);
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    expect(order).toEqual(['reveal', 'commit']);
  });

  it('a key that composes a character reveals nothing, and a shown layer reveals nothing', () => {
    const hidden = setup(false);
    fireEvent.keyDown(hidden.field, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(hidden.onReveal).not.toHaveBeenCalled();
    cleanup();
    const shown = setup(false, false);
    fireEvent.keyDown(shown.field, { key: 'Enter' });
    expect(shown.onReveal).not.toHaveBeenCalled();
    expect(shown.onCommit).toHaveBeenCalledOnce();
  });
});
