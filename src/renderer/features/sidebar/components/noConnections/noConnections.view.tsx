import { Button } from '@renderer/primitives/form/button';
import { isMac } from '@renderer/utils/platform';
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

        <div
          className="w-full rounded-lg border p-3 mt-2 text-left"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor:
              'color-mix(in srgb, var(--color-background-secondary) 50%, transparent)'
          }}
        >
          <div className="flex items-center justify-between gap-2">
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
