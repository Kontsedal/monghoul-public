/**
 * The command palette's mount point. `app.view.tsx` renders it only while open, so the view mounts
 * per open, but the controller is a persistent `ctx.attach` child of the root
 * (`app.ensureCommandPalette()`, built on first open, returned synchronously). Each mount calls
 * `api.open()`, which clears search and category and re-shows the open tip. The open and close
 * toggle stays a React hook in `useAppController.tsx`.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useEffect, useState } from 'react';
import { useCommandPaletteBridge } from './commandPalette.bridge';
import { CommandPaletteView } from './commandPalette.view';
import { usePaletteKeys } from './usePaletteKeys';

/** The persistent CommandPalette child's api, derived from the root accessor. */
type CommandPaletteApi = ReturnType<AppApi['ensureCommandPalette']>;

type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
};

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureCommandPalette());
  return <CommandPaletteBound api={api} open={open} onClose={onClose} />;
}

/** Split out so the bridge's hooks are never called conditionally past the guard. */
function CommandPaletteBound({
  api,
  open,
  onClose
}: CommandPaletteProps & { api: CommandPaletteApi }) {
  // Fresh palette on every open: the controller persists, so reset its per-open state
  // on each mount (mount == open under App.view's conditional render).
  useEffect(() => {
    api.open();
  }, [api]);
  const controller = useCommandPaletteBridge(api, { isOpen: open, onClose });
  usePaletteKeys(controller);
  return <CommandPaletteView controller={controller} />;
}
