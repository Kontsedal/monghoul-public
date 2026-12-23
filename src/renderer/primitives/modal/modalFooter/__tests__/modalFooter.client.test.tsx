import { ModalFooter } from '@renderer/primitives/modal/modalFooter/index';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('ModalFooter', () => {
  it('renders a Cancel button that calls onCancel', () => {
    const onCancel = vi.fn();
    render(<ModalFooter onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('supports a custom cancel label and action children', () => {
    render(
      <ModalFooter onCancel={() => {}} cancelLabel="Close">
        <button type="button">Save</button>
      </ModalFooter>
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('disables Cancel while loading', () => {
    render(<ModalFooter onCancel={() => {}} loading />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('renders leftContent', () => {
    render(<ModalFooter onCancel={() => {}} leftContent={<span>left slot</span>} />);
    expect(screen.getByText('left slot')).toBeInTheDocument();
  });

  /*
   * A running task leaves ONE control that stops it: no disabled `Cancel` beside a live
   * `Cancel Export`.
   */
  describe('while a task runs', () => {
    it('shows only the task cancel, with no dismiss, children or leftContent', () => {
      const onCancel = vi.fn();
      const onStop = vi.fn();
      render(
        <ModalFooter
          onCancel={onCancel}
          leftContent={<span>left slot</span>}
          task={{ cancelLabel: 'Cancel Import', onCancel: onStop, cancelTestId: 'stop' }}
        >
          <button type="button">Start Import</button>
        </ModalFooter>
      );

      expect(screen.getAllByRole('button')).toHaveLength(1);
      expect(screen.queryByText('left slot')).toBeNull();
      fireEvent.click(screen.getByTestId('stop'));
      expect(onStop).toHaveBeenCalledOnce();
      expect(onCancel).not.toHaveBeenCalled();
    });

    it('shows the progress beside the cancel, and the cancel before any progress arrives', () => {
      const task = { cancelLabel: 'Cancel Export', onCancel: () => {} };
      const { rerender } = render(<ModalFooter onCancel={() => {}} task={task} />);
      expect(screen.getByRole('button', { name: 'Cancel Export' })).toBeEnabled();
      expect(screen.queryByText('Exported 40 documents')).toBeNull();

      rerender(
        <ModalFooter
          onCancel={() => {}}
          task={{ ...task, progress: { progress: 40, description: 'Exported 40 documents' } }}
        />
      );
      expect(screen.getByText('Exported 40 documents')).toBeInTheDocument();
      expect(screen.getByText('40%')).toBeInTheDocument();
    });

    /*
     * The start button unmounts when the task starts, and the focus went with it to `<body>`,
     * outside the dialog's focus trap. The old footer kept it only because React reused one
     * `Button` node for Start and Cancel.
     */
    it('moves the focus to the cancel when the task starts, and back when it ends', () => {
      let setRunning!: (running: boolean) => void;
      const Footer = () => {
        const [running, set] = useState(false);
        setRunning = set;
        return (
          <ModalFooter
            onCancel={() => {}}
            task={running ? { cancelLabel: 'Cancel Import', onCancel: () => {} } : undefined}
          >
            <button type="button">Start Import</button>
          </ModalFooter>
        );
      };
      render(<Footer />);
      screen.getByRole('button', { name: 'Start Import' }).focus();

      act(() => setRunning(true));
      expect(screen.getByRole('button', { name: 'Cancel Import' })).toHaveFocus();

      act(() => setRunning(false));
      expect(screen.getByRole('button', { name: 'Start Import' })).toHaveFocus();
    });

    it('leaves the focus alone when a dialog opens with its task already running', () => {
      render(
        <>
          <button type="button">Outside</button>
          <ModalFooter
            onCancel={() => {}}
            task={{ cancelLabel: 'Cancel Export', onCancel: () => {} }}
          />
        </>
      );
      expect(screen.getByRole('button', { name: 'Cancel Export' })).not.toHaveFocus();
    });
  });
});
