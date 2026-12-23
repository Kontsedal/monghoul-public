/**
 * The view of a `redis` tab: one tab type for the key browser and
 * the console. It attaches to the collection-owned `redisTabController` through `useTabMember`.
 * The key browser is `redisBrowser.view.tsx`, the console `redisConsole.view.tsx`. A row this build
 * cannot read shows so.
 */
import { useValue } from '@kontsedal/olas-react';
import type { RedisTabApi } from '@renderer/features/redis/redisTab.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { useLayoutEffect } from 'react';
import { RedisBrowserView } from './browser/redisBrowser.view';
import { RedisConsoleView } from './console/redisConsole.view';

export function RedisTab({ tabId, isActive }: { tabId: string; isActive?: boolean }) {
  const api = useTabMember<RedisTabApi>(tabId);
  if (api === null) return null;
  return <RedisTabBound api={api} isActive={isActive} />;
}

function Notice({ text }: { text: string }) {
  return (
    <div className="p-4">
      <AlertBox variant="info" title="Redis">
        {text}
      </AlertBox>
    </div>
  );
}

function RedisTabBound({ api, isActive }: { api: RedisTabApi; isActive?: boolean }) {
  // A layout effect, as every tab bridge: a passive one could paint a frame with no record.
  // `setActive` latches the first query, so an unknown state does not run it; the view's countdown
  // takes an unknown state as shown.
  useLayoutEffect(() => {
    api.setActive(isActive ?? false);
  }, [api, isActive]);
  const tab = useValue(api.tab);
  const loadError = useValue(api.loadError);
  const browser = useValue(api.browser);
  const console = useValue(api.console);
  if (loadError !== null) {
    return (
      <div className="p-4" data-testid="redis-tab-load-error">
        <AlertBox variant="error" title="Redis">
          <p>{loadError}</p>
          <Button variant="secondary" size="xs" className="mt-2" onClick={api.retryLoad}>
            Retry
          </Button>
        </AlertBox>
      </div>
    );
  }
  if (!tab) return null;
  if (tab.unavailable) return <Notice text="This build cannot read this tab." />;
  if (tab.view === 'console') {
    return console ? <RedisConsoleView api={console} title={tab.title} /> : null;
  }
  return browser ? <RedisBrowserView api={browser} isActive={isActive ?? true} /> : null;
}

export default RedisTab;
