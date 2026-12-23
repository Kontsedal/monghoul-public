import { ToastProvider, useToast } from '@renderer/components/toast/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const Trigger = () => {
  const { error } = useToast();
  return (
    <button type="button" onClick={() => error('boom happened')}>
      go
    </button>
  );
};

/** The `toast:show` push an AI client causes through the `toast_show` MCP tool. */
const AiTrigger = () => {
  const { info } = useToast();
  return (
    <button type="button" onClick={() => info('the AI says hello', undefined, { source: 'mcp' })}>
      go
    </button>
  );
};

describe('Toast', () => {
  it('shows a toast when triggered', () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText('go'));
    expect(screen.getByText('boom happened')).toBeInTheDocument();
    expect(screen.getByTestId('toast-error')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renders a dismiss button', () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText('go'));
    expect(screen.getByLabelText('Dismiss')).toBeInTheDocument();
  });
});

describe('Toast — attribution', () => {
  it('marks a toast an AI client sent, inline with the message', () => {
    render(
      <ToastProvider>
        <AiTrigger />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText('go'));

    const marker = screen.getByTestId('toast-ai-marker');
    // The house robot, not the letters "AI" — the same mark the footer pill, the tab strip, the
    // approval announcer and the operation log use. It is the only thing on the toast saying
    // nobody at this screen caused the message, so it is labelled rather than hidden.
    expect(marker).toHaveTextContent('');
    expect(marker.querySelector('svg')).not.toBeNull();
    expect(marker).toHaveAttribute('title', 'Sent by an AI client over MCP');
    expect(screen.getByLabelText('Sent by an AI client over MCP')).toBe(marker);
    // Inside the message paragraph rather than beside it: the toast already carries a coloured
    // stripe and an icon, and a third chip next to them would be decoration.
    expect(screen.getByText(/the AI says hello/)).toContainElement(marker);
  });

  it('leaves an ordinary toast unmarked', () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText('go'));

    expect(screen.queryByTestId('toast-ai-marker')).toBeNull();
  });
});
