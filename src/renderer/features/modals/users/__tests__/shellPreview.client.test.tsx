/**
 * `ShellPreview` has three decisions worth pinning: it renders NOTHING for a `null`
 * command (which is how both callers say "this form has no honest shell equivalent"),
 * it starts collapsed, and the copy button works without expanding first — the common
 * case is copy-and-paste rather than read.
 */
import { ShellPreview } from '@renderer/features/modals/users/shellPreview';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const COMMAND = 'use admin\ndb.createUser({\n  user: "alice",\n  roles: []\n})';

describe('ShellPreview', () => {
  it('renders nothing at all when there is no command', () => {
    const { container } = render(<ShellPreview command={null} onCopy={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('starts collapsed and reveals the command when expanded', () => {
    render(<ShellPreview command={COMMAND} onCopy={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: /Run this in the shell instead/ });

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('shell-preview-command')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // The newlines matter — this is meant to be pasted.
    expect(screen.getByTestId('shell-preview-command')).toHaveTextContent(
      'use admin db.createUser({ user: "alice", roles: [] })'
    );

    fireEvent.click(toggle);
    expect(screen.queryByTestId('shell-preview-command')).not.toBeInTheDocument();
  });

  it('copies without needing to be expanded', () => {
    const onCopy = vi.fn();
    render(<ShellPreview command={COMMAND} onCopy={onCopy} />);
    expect(screen.queryByTestId('shell-preview-command')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(onCopy).toHaveBeenCalledOnce();
  });
});
