/**
 * The toast-action shortcut (Alt+Z by default): it runs the action of the newest toast
 * that has one, such as the Undo of "Theme applied". The toast stack sits at the end of the
 * document, many Tab stops from the library card the user just clicked, so a key is the route
 * the keyboard has to the action.
 *
 * Renders nothing. It sits inside `ToastProvider` and `KeybindingProvider` (`trpc.tsx`), which
 * `ToastProvider` itself is not.
 */
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { useToast } from './index';

export function ToastActionShortcut(): null {
  const { runNewestAction } = useToast();
  // With no action toast on screen the chord is declined, so Alt+Z still reaches the platform.
  useCommand('toast.runAction', () => (runNewestAction() ? undefined : false));
  return null;
}
