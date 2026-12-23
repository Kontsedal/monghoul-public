import { ToolbarButton } from '@renderer/components/toolbarButton/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests: they pin the observable contract (rendering, click, disabled/active
// props, title/data-testid/ref/className forwarding) rather than the styling mechanism.
describe('ToolbarButton', () => {
  it('renders its children inside a <button>', () => {
    render(<ToolbarButton onClick={() => {}}>Run</ToolbarButton>);
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument();
  });

  it('fires onClick when enabled', () => {
    const onClick = vi.fn();
    render(<ToolbarButton onClick={onClick}>Run</ToolbarButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is disabled when `disabled` is set', () => {
    render(
      <ToolbarButton onClick={() => {}} disabled>
        Run
      </ToolbarButton>
    );
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
  });

  it('renders the active (toggled) state without error', () => {
    render(
      <ToolbarButton onClick={() => {}} active>
        Tree
      </ToolbarButton>
    );
    expect(screen.getByRole('button', { name: 'Tree' })).toBeInTheDocument();
  });

  /*
   * An open menu's trigger is not a chosen thing: with the export menu open, Export and the chosen
   * Table tab beside it must not both wear the primary tint. An open trigger takes the hover ground
   * and the foreground, as `Dropdown`'s does; the tint stays for a toggle that is on.
   */
  it('paints an open trigger with the hover ground and a toggle that is on with the tint', () => {
    const tokens = (name: string) => screen.getByRole('button', { name }).className.split(/\s+/);
    render(
      <>
        <ToolbarButton onClick={() => {}} aria-expanded>
          Export
        </ToolbarButton>
        <ToolbarButton onClick={() => {}} active aria-pressed>
          Builder
        </ToolbarButton>
        <ToolbarButton onClick={() => {}} aria-expanded={false}>
          Closed
        </ToolbarButton>
      </>
    );
    expect(tokens('Export')).toEqual(expect.arrayContaining(['bg-hover', 'text-foreground']));
    expect(tokens('Export')).not.toContain('text-primary');
    expect(tokens('Builder')).toContain('text-primary');
    expect(tokens('Closed')).toContain('text-foreground-tertiary');
    expect(tokens('Closed')).not.toContain('bg-hover');
  });

  it('renders a disabled + active combination', () => {
    render(
      <ToolbarButton onClick={() => {}} active disabled>
        Tree
      </ToolbarButton>
    );
    expect(screen.getByRole('button', { name: 'Tree' })).toBeDisabled();
  });

  it('forwards title and data-testid to the button', () => {
    render(
      <ToolbarButton onClick={() => {}} title="Run query" data-testid="run-btn">
        Run
      </ToolbarButton>
    );
    const button = screen.getByTestId('run-btn');
    expect(button).toHaveAttribute('title', 'Run query');
  });

  it('forwards a ref to the underlying button', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <ToolbarButton ref={ref} onClick={() => {}}>
        Run
      </ToolbarButton>
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it('merges a caller-provided className', () => {
    render(
      <ToolbarButton onClick={() => {}} className="my-custom-class">
        Run
      </ToolbarButton>
    );
    expect(screen.getByRole('button', { name: 'Run' })).toHaveClass('my-custom-class');
  });
});
