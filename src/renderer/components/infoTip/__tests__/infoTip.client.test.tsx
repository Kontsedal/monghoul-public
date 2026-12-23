import { InfoTip } from '@renderer/components/infoTip/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('InfoTip', () => {
  // The icon form is the fallback, for the one shape that cannot take a label: a word already
  // inside another control, where wrapping it would nest a button in a button.
  it('renders a help icon when it has no label to wrap', () => {
    const { container } = render(<InfoTip text="Helpful" />);
    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  // The ordinary form. The label is the trigger, so the target is the whole word rather than a
  // 12px glyph, and the button's accessible name is the thing being explained.
  it('makes the label itself the trigger, with the label as the accessible name', () => {
    const { container } = render(<InfoTip text="Open connections right now">Current</InfoTip>);

    const trigger = screen.getByRole('button', { name: 'Current' });
    expect(trigger).toHaveTextContent('Current');
    // No icon: the underline on the label is the affordance.
    expect(container.querySelector('svg')).toBeNull();
    // `aria-label` would REPLACE the label as the name, which is the whole point of not setting it.
    expect(trigger).not.toHaveAttribute('aria-label');

    fireEvent.mouseEnter(trigger);
    expect(screen.getByText('Open connections right now')).toBeInTheDocument();
  });

  // The plan view's labels and headings: no line under the words, the tip still on hover and
  // focus.
  it('with underline="none" draws no line and still opens on hover and focus', () => {
    render(
      <InfoTip text="The time of the run" underline="none">
        Execution
      </InfoTip>
    );
    const trigger = screen.getByRole('button', { name: 'Execution' });
    expect(trigger.className).not.toMatch(/underline/);
    expect(trigger.className).toContain('cursor-help');
    fireEvent.focus(trigger);
    expect(screen.getByText('The time of the run')).toBeInTheDocument();
  });

  it('shows the tooltip text on hover and hides it on leave', () => {
    render(<InfoTip text="Helpful hint" />);
    const trigger = screen.getByRole('button', { name: 'More information' });
    fireEvent.mouseEnter(trigger);
    expect(screen.getByText('Helpful hint')).toBeInTheDocument();
    fireEvent.mouseLeave(trigger);
    expect(screen.queryByText('Helpful hint')).toBeNull();
  });

  // The reason the trigger is a <button> at all: a tooltip that only answers to `mouseenter` is
  // unreachable without a mouse. Breaking either the `onFocus` or the `onBlur` fails this.
  it('shows the tooltip on focus and hides it on blur', () => {
    render(<InfoTip text="Keyboard hint" />);
    const trigger = screen.getByRole('button', { name: 'More information' });

    fireEvent.focus(trigger);
    expect(screen.getByText('Keyboard hint')).toBeInTheDocument();

    fireEvent.blur(trigger);
    expect(screen.queryByText('Keyboard hint')).toBeNull();
  });

  // aria-describedby is what makes the text READ OUT rather than merely painted: without it the
  // tooltip is a floating div a screen reader never associates with the control.
  it('points aria-describedby at the tooltip only while it is open', () => {
    render(<InfoTip text="Described" />);
    const trigger = screen.getByRole('button', { name: 'More information' });
    expect(trigger).not.toHaveAttribute('aria-describedby');

    fireEvent.focus(trigger);
    const describedBy = trigger.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent('Described');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });
});
