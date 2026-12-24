/**
 * The grant methods of the dialog service. Each calls its host command with the filters the path
 * method passes to the plugin, and answers the host's `{ path, grant }`, or `null` for a cancel.
 * `vi.mock` is the seam here for the reason `platform.client.test.ts` gives: the subject is the adapter
 * over the Tauri module itself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { dialogService, hasDialogHost } from '@renderer/platform/services/dialogService';

beforeEach(() => {
  invoke.mockReset();
});

describe('dialogService.openFile', () => {
  it('asks dialog_open_path with the type filters and title, and answers the path', async () => {
    invoke.mockResolvedValue('/Users/me/.ssh/id_ed25519');
    await expect(dialogService.openFile('ssh-private-key')).resolves.toBe(
      '/Users/me/.ssh/id_ed25519'
    );
    expect(invoke).toHaveBeenCalledWith('dialog_open_path', {
      filters: [
        {
          name: 'Private Key Files',
          extensions: ['pem', 'key', 'rsa', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']
        },
        { name: 'All Files', extensions: ['*'] }
      ],
      title: null
    });
  });

  it('keeps the theme title, and answers null for a cancel', async () => {
    invoke.mockResolvedValue(null);
    await expect(dialogService.openFile('theme')).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledWith('dialog_open_path', {
      filters: [{ name: 'JSON', extensions: ['json'] }],
      title: 'Import Theme'
    });
  });
});

describe('dialogService grant methods', () => {
  it('openFileGrant asks dialog_open with the type filters and title, and answers the grant', async () => {
    invoke.mockResolvedValue({ path: '/data/theme.json', grant: 'g-1' });
    await expect(dialogService.openFileGrant('theme')).resolves.toEqual({
      path: '/data/theme.json',
      grant: 'g-1'
    });
    expect(invoke).toHaveBeenCalledWith('dialog_open', {
      filters: [{ name: 'JSON', extensions: ['json'] }],
      title: 'Import Theme'
    });
  });

  it('openFileGrant sends a null title for a type with none', async () => {
    invoke.mockResolvedValue(null);
    await dialogService.openFileGrant('csv');
    expect(invoke).toHaveBeenCalledWith('dialog_open', {
      filters: [{ name: 'CSV/TSV File', extensions: ['csv', 'tsv'] }],
      title: null
    });
  });

  it('saveFileGrant asks dialog_save with the extension appended and its filter', async () => {
    invoke.mockResolvedValue({ path: '/data/server.log', grant: 'g-2' });
    await expect(dialogService.saveFileGrant('log', 'server')).resolves.toEqual({
      path: '/data/server.log',
      grant: 'g-2'
    });
    expect(invoke).toHaveBeenCalledWith('dialog_save', {
      filters: [{ name: 'Log Files', extensions: ['log', 'txt'] }],
      defaultName: 'server.log'
    });
  });

  it('saveFileGrant gives a compressed CSV the two-part extension', async () => {
    invoke.mockResolvedValue(null);
    await dialogService.saveFileGrant('csv.gz', 'users');
    expect(invoke).toHaveBeenCalledWith('dialog_save', {
      filters: [{ name: 'Compressed CSV', extensions: ['csv.gz'] }],
      defaultName: 'users.csv.gz'
    });
  });

  it('openDirectoryGrant asks dialog_directory', async () => {
    invoke.mockResolvedValue({ path: '/data/out', grant: 'g-3' });
    await expect(dialogService.openDirectoryGrant()).resolves.toEqual({
      path: '/data/out',
      grant: 'g-3'
    });
    expect(invoke).toHaveBeenCalledWith('dialog_directory');
  });

  it('answers null when the user cancels', async () => {
    invoke.mockResolvedValue(null);
    const answers = [
      await dialogService.openFileGrant('json'),
      await dialogService.saveFileGrant('csv', 'rows'),
      await dialogService.openDirectoryGrant()
    ];
    expect(answers).toEqual([null, null, null]);
  });

  it('rejects when the host could not get a grant, so no caller gets a path without one', async () => {
    invoke.mockRejectedValue('The sidecar refused the grant with status 401');
    const errors: unknown[] = [];
    for (const call of [
      () => dialogService.openFileGrant('json'),
      () => dialogService.saveFileGrant('json', 'rows'),
      () => dialogService.openDirectoryGrant()
    ]) {
      try {
        await call();
        errors.push('no error');
      } catch (caught) {
        errors.push(caught);
      }
    }
    expect(errors).toEqual(
      Array.from({ length: 3 }, () => 'The sidecar refused the grant with status 401')
    );
  });
});

/** A renderer with no Tauri host keeps its download fallback. */
describe('hasDialogHost', () => {
  it('is false in a plain browser and true under a Tauri host', () => {
    expect(hasDialogHost()).toBe(false);
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    try {
      expect(hasDialogHost()).toBe(true);
    } finally {
      delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    }
  });
});

/**
 * The Mac App Store build's folder step for SQLite. The host decides; the renderer passes its
 * answer.
 */
describe('folderAccess', () => {
  it('asks the host about the picked file and passes its answer on', async () => {
    invoke.mockResolvedValue('other-folder');
    expect(await dialogService.folderAccess('/data/shop.db')).toBe('other-folder');
    expect(invoke).toHaveBeenCalledWith('dialog_folder_access', { path: '/data/shop.db' });
  });
});
