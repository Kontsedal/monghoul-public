/**
 * The toast-action shortcut: Alt+Z runs the newest toast's action, and declines the chord when no
 * toast has one, so the key still reaches the platform.
 */
import { ToastProvider, useToast } from '@renderer/components/toast';
import { ToastActionShortcut } from '@renderer/components/toast/toastActionShortcut';
import { COMMAND_MAP } from '@renderer/keybindings/commands';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (e: KeyboardEvent) => unknown>()
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useCommand: (id: string, handler: (e: KeyboardEvent) => unknown) => {
    mocks.handlers.set(id, handler);
  }
}));

describe('ToastActionShortcut', () => {
  it('is Alt+Z, which no other command takes, and stays out of text fields', () => {
    const command = COMMAND_MAP['toast.runAction'];
    expect(command.defaultKeys).toEqual(['alt+KeyZ']);
    expect(command.allowInInput).toBeUndefined();
    const others = Object.values(COMMAND_MAP).filter((c) => c.id !== 'toast.runAction');
    expect(others.some((c) => c.defaultKeys.includes('alt+KeyZ'))).toBe(false);
  });

  it('runs the newest action, and declines the chord when no toast has one', async () => {
    let api: ReturnType<typeof useToast> | null = null;
    const Probe = () => {
      api = useToast();
      return null;
    };
    render(
      <ToastProvider>
        <Probe />
        <ToastActionShortcut />
      </ToastProvider>
    );
    const press = () => mocks.handlers.get('toast.runAction')?.(new KeyboardEvent('keydown'));

    expect(press()).toBe(false);

    const onClick = vi.fn();
    act(() => api!.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick } }));
    await act(async () => {
      expect(press()).toBeUndefined();
    });
    expect(onClick).toHaveBeenCalledOnce();
    // The used action closes its toast after the exit animation. Waiting for it keeps the close
    // timer from firing after the file's window is gone.
    await waitFor(() => expect(screen.queryByText('Theme "Dusk" applied')).toBeNull());
  });
});
