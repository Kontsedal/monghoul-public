import { Button } from '@renderer/primitives/form/button';
import { memo } from 'react';
import { MdRefresh, MdWarning } from 'react-icons/md';
import type { ServerHealthBannerController } from './serverHealthBanner.view.types';

export const ServerHealthBannerView = memo(function ServerHealthBannerView({
  controller
}: {
  controller: ServerHealthBannerController;
}) {
  const { isDead, isStopped, isReloading, onReload, onRestart } = controller;

  if (!isDead && !isStopped) return null;

  return (
    /*
     * The accent is on the edge and the icon, not the prose, as in `AlertBox`: `warning` text on a
     * warning wash fails 4.5:1 in several built-in themes, and `themeContrast.client.test.ts` measures
     * `warning` on plain surfaces only. So a neutral ground, the colour on border and icon, and a
     * real `Button` for Restart, whose pair the contrast test does gate.
     */
    <div
      role="alert"
      data-testid="server-health-banner"
      className="flex items-center justify-center gap-3 px-4 py-2 text-xs font-medium shrink-0 bg-background-secondary text-foreground"
      style={{ borderBottom: '1px solid var(--color-warning)' }}
    >
      <MdWarning size={14} className="text-warning shrink-0" />
      <span>
        {isStopped
          ? "Monghoul's background service stopped. Queries, saves and connections do not work until Monghoul restarts. Text you typed since then is not saved, so copy what you need first."
          : 'Server connection lost. The backend process may have crashed.'}
      </span>
      <Button
        type="button"
        onClick={isStopped ? onRestart : onReload}
        disabled={isReloading}
        loading={isReloading}
        variant="primary"
        size="sm"
        className="shrink-0"
      >
        {!isReloading && <MdRefresh size={13} />}
        {isReloading ? 'Restarting...' : isStopped ? 'Restart Monghoul' : 'Restart App'}
      </Button>
    </div>
  );
});
