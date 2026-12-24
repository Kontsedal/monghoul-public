/**
 * The startup failure screen: it shows the text it is given, the names as code, and the "Open data
 * folder" button only where there is a folder to open.
 */

import { startupFailureText } from '@renderer/features/startupFailure/startupFailure.helpers';
import { StartupFailureView } from '@renderer/features/startupFailure/startupFailure.view';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const FAILURE = {
  code: 'STORE_STAGE_FAILED',
  message: 'Migration stage m09-later failed and changed nothing.',
  backupFile: 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db',
  appVersion: null,
  dataDir: '/home/a/.local/share/com.monghoul.app'
};

describe('StartupFailureView', () => {
  it('shows the reason, the folder, the backup and the numbered steps', () => {
    const onOpenFolder = vi.fn();
    render(<StartupFailureView text={startupFailureText(FAILURE)} onOpenFolder={onOpenFolder} />);

    const alert = screen.getByRole('alert');
    expect(screen.getByRole('heading', { name: 'Monghoul could not start' })).toBeTruthy();
    expect(alert.textContent).toContain('Migration stage m09-later failed and changed nothing.');
    expect(alert.textContent).toContain('/home/a/.local/share/com.monghoul.app');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Quit Monghoul.',
      'In the data folder, delete monghoul-v2.db-wal and monghoul-v2.db-shm.',
      'Copy backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db over monghoul-v2.db. Keep the backup file.',
      'Install Monghoul 2.0.0 and start it.'
    ]);
    // The names in a step are code, and no backtick reaches the screen.
    const codes = screen
      .getAllByRole('listitem')
      .flatMap((item) => Array.from(item.querySelectorAll('code')).map((code) => code.textContent));
    expect(codes).toEqual([
      'monghoul-v2.db-wal',
      'monghoul-v2.db-shm',
      'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db',
      'monghoul-v2.db'
    ]);
    expect(alert.textContent).not.toContain('`');

    fireEvent.click(screen.getByRole('button', { name: 'Open data folder' }));
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
  });

  it('has no button where there is no folder to open, and no rows with nothing to show', () => {
    render(
      <StartupFailureView
        text={startupFailureText({
          ...FAILURE,
          code: 'STARTUP_TIMEOUT',
          backupFile: null,
          dataDir: null
        })}
      />
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Data folder')).toBeNull();
    expect(screen.queryByText('Backup')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('shows a message from the store as text, never as markup', () => {
    render(
      <StartupFailureView
        text={startupFailureText({
          ...FAILURE,
          code: 'STORE_SHAPE_CONFLICT',
          message: 'The table <img src=x onerror=alert(1)> has another type.'
        })}
      />
    );
    expect(screen.getByRole('alert').querySelector('img')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
