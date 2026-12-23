/**
 * The palette's own keys, as catalog commands in the `palette` context:
 * the next and previous category, the preview toggle, Copy and the secondary action. As catalog
 * commands the Hotkeys modal lists and rebinds them. The dispatcher skips a key press inside an
 * IME composition, and the `palette` context outranks every other one while the focus is in the
 * palette.
 */

import type { CommandPaletteController } from '@renderer/features/commandPalette/commandPalette.types';
import { useCommand } from '@renderer/keybindings/useKeybindings';

export function usePaletteKeys(controller: CommandPaletteController): void {
  useCommand('palette.category.next', () => controller.cycleCategory(1));
  useCommand('palette.category.previous', () => controller.cycleCategory(-1));
  useCommand('palette.preview.toggle', () => controller.togglePreview());
  useCommand('palette.row.secondary', () => controller.runAction('secondary'));
  // Open catalog or Retry on the note: Tab cannot reach the note's button.
  useCommand('palette.note.action', () => controller.runNoteAction());
  // The type select, as the note's button, is out of Tab's reach.
  useCommand('palette.type.next', () => controller.cycleTypeFilter());
  useCommand('palette.row.copy', (e) => {
    // Someone who selected part of their own query in the box wants that text, not the row's.
    const target = e.target;
    if (target instanceof HTMLInputElement && target.selectionStart !== target.selectionEnd) {
      return false;
    }
    controller.runAction('copy');
    return true;
  });
}
