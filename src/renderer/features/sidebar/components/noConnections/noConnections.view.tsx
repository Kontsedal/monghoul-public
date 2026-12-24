import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { isMac } from '@renderer/utils/platform';
import { PREFERENCE_COPY } from '@renderer/workspace/settings/preferenceCopy';
import { memo } from 'react';
import { MdAdd } from 'react-icons/md';
import type { NoConnectionsController } from './noConnections.view.types';

const modKey = isMac() ? '\u2318' : 'Ctrl+';

export const NoConnectionsView = memo(function NoConnectionsView({
  controller
}: {
  controller: NoConnectionsController;
}) {
  return (
    <div
      className="flex flex-col h-full items-center justify-center p-6 animate-empty-state-in"
      style={{
        background:
          'linear-gradient(to bottom, var(--color-background-secondary) 0%, var(--color-background) 100%)'
      }}
    >
      <div className="flex flex-col items-center gap-4 max-w-sm w-full text-center">
        {/* Hero */}
        <div className="space-y-2">
          <h3
            className="text-base font-semibold tracking-tight"
            style={{ color: 'var(--color-foreground)' }}
          >
            No Connections Yet
          </h3>
          <p
            className="text-xs leading-relaxed text-balance"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            Add a MongoDB, PostgreSQL, ClickHouse, SQLite or Redis connection to start exploring.
          </p>
        </div>

        <Button
          onClick={controller.onAddConnection}
          variant="primary"
          size="md"
          data-testid="empty-state-add-connection-btn"
        >
          <MdAdd className="mr-1.5" size={18} />
          Add Connection
          <kbd
            className="text-10 px-1 py-0.5 rounded ml-2 opacity-60"
            style={{ backgroundColor: 'rgba(0,0,0,0.15)' }}
          >
            {modKey}N
          </kbd>
        </Button>

        {/*
          CONSENT ONLY, and the explanation is shown rather than hidden.

          A first-time user has no basis for deciding about tip overlays or schema sample sizes,
          so those live in Settings (`appMenuDrawer`). The one choice made here is a privacy
          choice, so its terms are on screen, not in a tooltip.
        */}
        <div
          className="w-full rounded-lg border p-3 mt-2 text-left"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor:
              'color-mix(in srgb, var(--color-background-secondary) 50%, transparent)'
          }}
        >
          <Checkbox
            size="sm"
            checked={controller.telemetry.checked}
            onChange={controller.telemetry.onToggle}
            label={PREFERENCE_COPY.telemetry.label}
            description={PREFERENCE_COPY.telemetry.description}
          />
          <div
            className="flex items-center justify-between gap-2 mt-2.5 pt-2.5"
            style={{ borderTop: '1px solid var(--color-border)' }}
          >
            <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
              Tips, updates and schema analysis
            </span>
            <Button onClick={controller.onOpenSettings} variant="ghost" size="xs">
              Settings
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
});
