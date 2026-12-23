/**
 * ThemeSelector's mount point. `footer.view.tsx` mounts a bare `<ThemeSelector />`, so the api
 * comes through the root (`app.ensureFooter().ensureThemeSelector()`, synchronous); the Footer
 * child already exists because this renders inside `FooterView`. The view mounts and unmounts with
 * the `footer.themeSelector` toggle; the controller does not (`footer.controller.ts`).
 */

import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useState } from 'react';
import { useThemeSelectorBridge } from './themeSelector.bridge';
import { ThemeSelectorView } from './themeSelector.view';

/** The child's api, derived from the root accessors (no controller import). */
type ThemeSelectorApi = ReturnType<ReturnType<AppApi['ensureFooter']>['ensureThemeSelector']>;

export function ThemeSelector(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureFooter().ensureThemeSelector());
  return <ThemeSelectorBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ThemeSelectorBound({ api }: { api: ThemeSelectorApi }) {
  const controller = useThemeSelectorBridge(api);
  return <ThemeSelectorView controller={controller} />;
}
