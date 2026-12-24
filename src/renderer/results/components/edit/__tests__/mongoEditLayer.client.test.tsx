import { signal } from '@kontsedal/olas-core';
import {
  type MongoEditApi,
  MongoEditLayer
} from '@renderer/results/components/edit/mongoEditLayer';
import type { EditableType, EditingState } from '@renderer/results/values/documentEdit';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * MongoDB's value editor in the anchored editor's layer: the chip lists the BSON types and the
 * commit is Save; Enter saves, Escape cancels, Tab is the browser's; a click away closes an
 * unchanged edit and keeps a changed one with a flash; a refusal and the saving state show in
 * place.
 */

function fakeEdit(state: Partial<EditingState> = {}) {
  const editingState = signal<EditingState | null>({
    path: 'doc[0].qty',
    value: '3',
    originalValue: '3',
    originalType: 'int32',
    currentType: 'int32',
    ...state
  });
  const isSaving = signal(false);
  const enumValues = signal<string[] | undefined>(undefined);
  const attention = signal(0);
  const edit: MongoEditApi = {
    editingState,
    isSaving,
    enumValues,
    setValue: vi.fn((value: unknown) => {
      const now = editingState.peek();
      if (now) editingState.set({ ...now, value });
    }),
    setType: vi.fn((type: EditableType) => {
      const now = editingState.peek();
      if (now) editingState.set({ ...now, currentType: type });
    }),
    save: vi.fn(),
    cancel: vi.fn(() => editingState.set(null)),
    grow: vi.fn(() => {
      const now = editingState.peek();
      if (now) editingState.set({ ...now, expanded: true });
    }),
    attention
  };
  return { edit, editingState, isSaving, enumValues, attention };
}

function Host({
  edit,
  anchored = true,
  onReveal,
  alignNumbers
}: {
  edit: MongoEditApi;
  /** False: the row scrolled out of the virtualizer's range, and the anchor is gone. */
  anchored?: boolean;
  onReveal?: () => void;
  alignNumbers?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  return (
    <div data-kb-context="table">
      <div ref={scrollerRef}>
        {anchored && (
          <div className="tv-cell tv-cell--editing" data-column="qty">
            3
          </div>
        )}
      </div>
      <div ref={hostRef} data-edit-layer>
        <MongoEditLayer
          edit={edit}
          hostRef={hostRef}
          scrollerRef={scrollerRef}
          findAnchor={(scroller) => scroller?.querySelector('.tv-cell--editing') ?? null}
          isSmall={false}
          onReveal={onReveal}
          {...(alignNumbers === undefined ? {} : { alignNumbers })}
        />
      </div>
    </div>
  );
}

const field = () => screen.getByTestId('edit-value') as HTMLInputElement;

describe('MongoEditLayer', () => {
  it("a number aligns left in the tree, whose values all show at the left (the user's report)", () => {
    const { edit } = fakeEdit();
    render(<Host edit={edit} alignNumbers={false} />);
    expect(field().style.textAlign).not.toBe('right');
  });

  it('with Stage edits on, the commit says Stage and Enter stages', () => {
    const { edit } = fakeEdit();
    render(<Host edit={{ ...edit, commit: signal('Stage') }} />);
    expect(field()).toHaveAccessibleDescription(
      'Enter stages. Escape cancels. Alt Down changes the type.'
    );
    expect(screen.getByRole('button', { name: 'Stage' })).toBeTruthy();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(edit.save).toHaveBeenCalledOnce();
  });

  it('names the field by its path, lists the BSON types and saves with Enter', () => {
    const { edit } = fakeEdit();
    render(<Host edit={edit} />);
    expect(field()).toHaveAccessibleName('Edit qty');
    expect(field()).toHaveAccessibleDescription(
      'Enter saves. Escape cancels. Alt Down changes the type.'
    );
    expect(screen.getByTestId('edit-type')).toHaveTextContent('Int32');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('title', 'Save (Enter)');
    // A number aligns right, as its cell does.
    expect(field().style.textAlign).toBe('right');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(edit.save).toHaveBeenCalledOnce();
    // Tab is the browser's: no chain moves the edit.
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(true);
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(edit.cancel).toHaveBeenCalledOnce();
  });

  it('a click away closes an unchanged edit, and keeps a changed one with a flash', async () => {
    const { edit, editingState } = fakeEdit();
    render(<Host edit={edit} />);
    fireEvent.change(field(), { target: { value: '4' } });
    act(() => field().blur());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(edit.cancel).not.toHaveBeenCalled();
    expect(screen.getByTestId('anchored-editor-panel')).toHaveAttribute('data-attention', 'true');
    // Back to the opening value: a click away closes it, and nothing is written.
    act(() => editingState.set({ ...editingState.peek()!, value: '3' }));
    act(() => field().focus());
    act(() => field().blur());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(edit.cancel).toHaveBeenCalledOnce();
    expect(edit.save).not.toHaveBeenCalled();
  });

  it('shows a refusal under the field with Save off, and the spinner while it saves', () => {
    const { edit, editingState, isSaving } = fakeEdit({ value: '1.5', error: 'Not an Int32' });
    render(<Host edit={edit} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Not an Int32');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    act(() => {
      editingState.set({ ...editingState.peek()!, error: undefined });
      isSaving.set(true);
    });
    // Busy: the button is off and draws the spinner.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('a Boolean is true and false; a Date drops the calendar; Null takes a typed String', () => {
    const bool = fakeEdit({ value: true, originalValue: true, currentType: 'boolean' });
    const { unmount } = render(<Host edit={bool.edit} />);
    expect(screen.getByTestId('edit-boolean-true')).toBeChecked();
    fireEvent.keyDown(screen.getByTestId('edit-boolean-true'), { key: 'f' });
    expect(bool.edit.setValue).toHaveBeenCalledWith(false);
    unmount();

    const date = fakeEdit({
      value: '2026-10-01T09:30:00.000Z',
      originalValue: '2026-10-01T09:30:00.000Z',
      currentType: 'date'
    });
    const second = render(<Host edit={date.edit} />);
    expect(screen.getByTestId('edit-calendar')).toBeInTheDocument();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByTestId('edit-calendar')).toBeNull();
    expect(date.edit.cancel).not.toHaveBeenCalled();
    second.unmount();

    const nul = fakeEdit({ value: null, originalValue: null, currentType: 'null' });
    render(<Host edit={nul.edit} />);
    expect(field().placeholder).toBe('null');
    fireEvent.change(field(), { target: { value: 'x' } });
    expect(nul.edit.setType).toHaveBeenCalledWith('string');
    expect(nul.edit.setValue).toHaveBeenCalledWith('x');
  });

  it('a String with suggestions lists them; a line break grows it into the text box', () => {
    const { edit, enumValues } = fakeEdit({
      path: 'doc[0].status',
      value: 'paid',
      originalValue: 'paid',
      currentType: 'string',
      originalType: 'string'
    });
    act(() => enumValues.set(['paid', 'pending', 'shipped']));
    render(<Host edit={edit} />);
    expect(screen.getByTestId('edit-enum-option-pending')).toBeInTheDocument();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(edit.setValue).toHaveBeenCalledWith('pending');
    expect(edit.save).toHaveBeenCalledOnce();
    fireEvent.keyDown(field(), { key: 'Enter', altKey: true });
    // The grown text box is part of the edit's state, so a new draw keeps it.
    expect(edit.grow).toHaveBeenCalledOnce();
    expect(field().tagName).toBe('TEXTAREA');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute(
      'title',
      'Save (Ctrl+Enter)'
    );
  });

  it('Enter saves nothing while a value refusal stands or a write runs', () => {
    // Enter must not call save while Save is off: the refusal would close the edit, or a second
    // write would go out while the first ran.
    const refused = fakeEdit({ value: 'bad', error: 'Not an Int32' });
    const first = render(<Host edit={refused.edit} />);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(refused.edit.save).not.toHaveBeenCalled();
    first.unmount();

    const saving = fakeEdit({ value: '4' });
    saving.isSaving.set(true);
    render(<Host edit={saving.edit} />);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(saving.edit.save).not.toHaveBeenCalled();
  });

  it('a refused write shows under the field, and Save tries again', () => {
    const { edit } = fakeEdit({ value: '4', writeError: 'Document failed validation' });
    render(<Host edit={edit} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Document failed validation');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(edit.save).toHaveBeenCalledOnce();
  });

  it('an Escape that ends a composition does not cancel the edit', () => {
    const { edit } = fakeEdit();
    render(<Host edit={edit} />);
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true, keyCode: 229 });
    expect(edit.cancel).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(edit.cancel).toHaveBeenCalledOnce();
  });

  it('a key in the hidden layer asks the view to bring the anchor back', () => {
    // MongoDB must pass `onReveal`: otherwise the hidden field takes keys, and Enter writes.
    const { edit } = fakeEdit();
    const onReveal = vi.fn();
    const { rerender } = render(<Host edit={edit} onReveal={onReveal} />);
    fireEvent.keyDown(field(), { key: 'ArrowLeft' });
    expect(onReveal).not.toHaveBeenCalled();
    rerender(<Host edit={edit} onReveal={onReveal} anchored={false} />);
    // The field stays, with its text and its focus; only its look hides.
    expect(field()).toHaveValue('3');
    fireEvent.keyDown(field(), { key: 'ArrowLeft' });
    expect(onReveal).toHaveBeenCalledOnce();
  });

  it('Enter in the hidden field reveals the anchor before it saves', () => {
    // The field must not stop Enter before the layer's reveal, or it saves unseen.
    const { edit } = fakeEdit({ value: '4' });
    const onReveal = vi.fn();
    const { rerender } = render(<Host edit={edit} onReveal={onReveal} />);
    rerender(<Host edit={edit} onReveal={onReveal} anchored={false} />);
    expect(screen.getByTestId('anchored-editor')).toHaveAttribute('data-hidden', 'true');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onReveal).toHaveBeenCalledOnce();
    expect(edit.save).toHaveBeenCalledOnce();
  });

  it('the field is read-only while the write runs', () => {
    // The field must not take typing that the write's success then throws away.
    const { edit, isSaving } = fakeEdit({ value: '4' });
    render(<Host edit={edit} />);
    expect(field()).not.toHaveAttribute('readonly');
    act(() => isSaving.set(true));
    expect(field()).toHaveAttribute('readonly');
    act(() => isSaving.set(false));
    expect(field()).not.toHaveAttribute('readonly');
  });

  it('a refused new edit flashes the open one', () => {
    const { edit, attention } = fakeEdit({ value: '4' });
    render(<Host edit={edit} />);
    expect(screen.getByTestId('anchored-editor-panel')).not.toHaveAttribute(
      'data-attention',
      'true'
    );
    act(() => attention.set(1));
    expect(screen.getByTestId('anchored-editor-panel')).toHaveAttribute('data-attention', 'true');
  });
});
