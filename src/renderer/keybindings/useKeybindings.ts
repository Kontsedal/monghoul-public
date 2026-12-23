import { useContext, useEffect, useRef } from 'react';
import { KeybindingContext, type KeybindingContextValue } from './keybindingProvider';
import type { CommandHandler, CommandId } from './types';

/** Access the keybinding registry. Throws outside a {@link KeybindingProvider}. */
export function useKeybindings(): KeybindingContextValue {
  const ctx = useContext(KeybindingContext);
  if (!ctx) throw new Error('useKeybindings must be used within a KeybindingProvider');
  return ctx;
}

/**
 * Register a handler for a command. The wrapper is stable and always calls the
 * latest closure, so the handler reads current state without re-registering.
 */
export function useCommand(id: CommandId, handler: CommandHandler): void {
  const { registerCommand } = useKeybindings();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const wrapper: CommandHandler = (e) => ref.current(e);
    return registerCommand(id, wrapper);
  }, [id, registerCommand]);
}
