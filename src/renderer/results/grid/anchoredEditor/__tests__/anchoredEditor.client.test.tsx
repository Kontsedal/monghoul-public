import {
  AnchoredEditor,
  type AnchoredEditorProps,
  editHint
} from '@renderer/results/grid/anchoredEditor/anchoredEditor';
import {
  BooleanField,
  booleanFieldWidth,
  TextBoxField
} from '@renderer/results/grid/anchoredEditor/layerFields';
import { EditToolbar, type EditToolbarProps } from '@renderer/results/grid/anchoredEditor/toolbar';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The anchored editor's views: a render smoke test. It proves what the views draw from their
 * props: the toolbar's words and names, the type chip only with a choice, the refusal line and
 * the ids the field points to, and the side and the edge the layer takes. Placement is not
 * measured here.
 */

const ANCHOR = { left: 100, top: 40, width: 200, height: 26 };

function toolbar(over: Partial<EditToolbarProps> = {}): EditToolbarProps {
  return {
    commit: 'Stage',
    commitKey: 'Enter',
    onCommit: vi.fn(),
    onCancel: vi.fn(),
    ...over
  };
}

function layer(over: Partial<AnchoredEditorProps> = {}): AnchoredEditorProps {
  return {
    anchor: ANCHOR,
    hint: 'Enter stages. Escape cancels.',
    field: (ids) => (
      <input
        data-testid="edit-value"
        aria-describedby={ids.describedBy}
        aria-errormessage={ids.errorId}
      />
    ),
    toolbar: <EditToolbar {...toolbar()} />,
    ...over
  };
}

describe('EditToolbar', () => {
  it('names the SQL buttons Stage and Cancel, with the keys as tooltips', () => {
    render(<EditToolbar {...toolbar()} />);
    expect(screen.getByRole('toolbar', { name: 'Edit actions' })).toBeInTheDocument();
    const stage = screen.getByRole('button', { name: 'Stage' });
    expect(stage).toHaveAttribute('title', 'Stage (Enter)');
    expect(stage).toHaveAttribute('aria-keyshortcuts', 'Enter');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute(
      'title',
      'Cancel (Escape)'
    );
  });

  it('names the MongoDB commit Save, and a text box commits with Ctrl+Enter', () => {
    render(<EditToolbar {...toolbar({ commit: 'Save', commitKey: 'Ctrl+Enter' })} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('title', 'Save (Ctrl+Enter)');
    expect(save).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
  });

  it('shows the type chip only with two choices or more', () => {
    const { rerender } = render(
      <EditToolbar
        {...toolbar({ typeValue: 'string', typeOptions: [{ value: 'string', label: 'Value' }] })}
      />
    );
    expect(screen.queryByTestId('edit-type')).not.toBeInTheDocument();
    rerender(
      <EditToolbar
        {...toolbar({
          typeValue: 'string',
          typeOptions: [
            { value: 'string', label: 'Value' },
            { value: 'null', label: 'NULL' }
          ]
        })}
      />
    );
    expect(screen.getByTestId('edit-type')).toBeInTheDocument();
  });

  it('puts the chip, Cancel and the commit in that order', () => {
    render(
      <EditToolbar
        {...toolbar({
          typeValue: 'string',
          typeOptions: [
            { value: 'string', label: 'Value' },
            { value: 'null', label: 'NULL' }
          ]
        })}
      />
    );
    const ids = [...screen.getByRole('toolbar').querySelectorAll('[data-testid]')].map((e) =>
      e.getAttribute('data-testid')
    );
    const order = ids.filter((id) => ['edit-type', 'edit-cancel', 'edit-save'].includes(id ?? ''));
    expect(order).toEqual(['edit-type', 'edit-cancel', 'edit-save']);
  });

  it('with no type chip the bar shows the label, cut with a title; a chip takes its place', () => {
    const options = [
      { value: 'string' as const, label: 'Value' },
      { value: 'null' as const, label: 'NULL' }
    ];
    const { rerender } = render(<EditToolbar {...toolbar({ label: 'Value of token' })} />);
    const label = screen.getByTestId('edit-label');
    expect(label).toHaveTextContent('Value of token');
    expect(label).toHaveAttribute('title', 'Value of token');
    expect(label.className).toContain('truncate');
    // A base size of 0: the label shrinks before the buttons wrap.
    expect(label.className).toContain('basis-0');
    expect(label.className).toContain('flex-1');
    rerender(
      <EditToolbar
        {...toolbar({ label: 'name · text', typeValue: 'string', typeOptions: options })}
      />
    );
    expect(screen.queryByTestId('edit-label')).not.toBeInTheDocument();
    expect(screen.getByTestId('edit-type')).toBeInTheDocument();
    rerender(<EditToolbar {...toolbar()} />);
    expect(screen.queryByTestId('edit-label')).not.toBeInTheDocument();
  });

  it('turns the commit off while a refusal stands, and calls the handlers', () => {
    const props = toolbar({ blocked: true });
    const { rerender } = render(<EditToolbar {...props} />);
    expect(screen.getByRole('button', { name: 'Stage' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    rerender(<EditToolbar {...props} blocked={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));
    expect(props.onCommit).toHaveBeenCalledTimes(1);
  });
});

describe('AnchoredEditor', () => {
  it('sits on the anchor, below and left-aligned by default', () => {
    render(<AnchoredEditor {...layer()} />);
    const box = screen.getByTestId('anchored-editor');
    expect(box).toHaveAttribute('data-side', 'below');
    expect(box).toHaveAttribute('data-align', 'left');
    expect(box.style.left).toBe('100px');
    expect(box.style.top).toBe('40px');
    expect(box.style.transform).toBe('translate(0, 0)');
  });

  it('takes the cell bottom and right edge when flipped above and right-aligned', () => {
    render(<AnchoredEditor {...layer({ side: 'above', align: 'right' })} />);
    const box = screen.getByTestId('anchored-editor');
    expect(box.style.left).toBe('300px');
    expect(box.style.top).toBe('66px');
    expect(box.style.transform).toBe('translate(-100%, -100%)');
    expect(box.className).toContain('flex-col-reverse');
    expect(screen.getByTestId('anchored-editor-panel').className).toContain('flex-col-reverse');
  });

  it('points the field to the hint, and to the refusal when there is one', () => {
    const { rerender } = render(<AnchoredEditor {...layer()} />);
    const field = screen.getByTestId('edit-value');
    const hintId = field.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(hintId)).toHaveTextContent('Enter stages. Escape cancels.');
    expect(field).not.toHaveAttribute('aria-errormessage');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(<AnchoredEditor {...layer({ error: 'The draft holds 1 MiB at most.' })} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The draft holds 1 MiB at most.');
    expect(screen.getByTestId('edit-value')).toHaveAttribute('aria-errormessage', alert.id);
  });

  it('draws what drops from the field in the panel, before the toolbar', () => {
    render(<AnchoredEditor {...layer({ drop: <div data-testid="drop">list</div> })} />);
    const panel = screen.getByTestId('anchored-editor-panel');
    const drop = screen.getByTestId('drop');
    const bar = screen.getByRole('toolbar');
    expect(panel).toContainElement(drop);
    expect(drop.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('editHint', () => {
  it('says the keys a screen reader user needs', () => {
    expect(editHint({ commit: 'Stage' })).toBe('Enter stages. Escape cancels.');
    expect(editHint({ commit: 'Save', multiline: true, typeChoice: true })).toBe(
      'Ctrl Enter saves. Escape cancels. Alt Down changes the type.'
    );
  });
});

describe('the layer fields', () => {
  it('the text box starts at 4 rows and stops at 10', () => {
    const { rerender } = render(
      <TextBoxField value="one" ariaLabel="Edit note · text" onChange={vi.fn()} />
    );
    expect(screen.getByTestId('edit-value')).toHaveAttribute('rows', '4');
    rerender(
      <TextBoxField value={'a\n'.repeat(20)} ariaLabel="Edit note · text" onChange={vi.fn()} />
    );
    expect(screen.getByTestId('edit-value')).toHaveAttribute('rows', '10');
  });

  it('the boolean group grows over a narrow cell and stays small in a wide one', () => {
    expect(booleanFieldWidth(60)).toBe(90);
    expect(booleanFieldWidth(120)).toBe(120);
    // A tree's value cell is as wide as the window.
    expect(booleanFieldWidth(1700)).toBe(140);
  });

  it('the boolean is a radio group of true and false', () => {
    const onChange = vi.fn();
    render(<BooleanField value={true} ariaLabel="Edit urgent · bool" onChange={onChange} />);
    expect(screen.getByRole('radiogroup', { name: 'Edit urgent · bool' })).toBeInTheDocument();
    expect(screen.getByTestId('edit-boolean-true')).toBeChecked();
    fireEvent.click(screen.getByTestId('edit-boolean-false'));
    expect(onChange).toHaveBeenCalledWith(false);
  });
});
