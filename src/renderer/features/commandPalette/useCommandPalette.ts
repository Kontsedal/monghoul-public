/**
 * The palette's open/close state, consumed by `useAppController.tsx`.
 *
 * It stays React-owned rather than moving into the controller because it is two React hooks and
 * the toggle is registered through the central keybinding dispatcher (`useCommand`), and
 * `KeybindingsService` deliberately exposes no command-registration surface. `index.tsx`
 * re-exports it, so `useAppController.tsx`'s import path is unchanged.
 */
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { useState } from 'react';

export const useCommandPalette = () => {
  const [open, setOpen] = useState(false);
  // The central dispatcher owns the toggle; its capture phase beats Monaco's Ctrl+K chord prefix.
  useCommand('app.toggleCommandPalette', () => setOpen((prev) => !prev));
  return { open, setOpen };
};
