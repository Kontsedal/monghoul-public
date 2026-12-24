import { rejection } from '@tests/helpers/rejection';
import { describe, expect, it, vi } from 'vitest';
import { invoke } from '../mocks/tauri-core';
import { clickWhenEnabled } from '../sceneClick';

/**
 * `Modals/Export Database Running` must draw the running dialog, not the idle one. The stub
 * answers the folder pick, so the destination is filled and the click on Export runs; a click on
 * a control that stays disabled throws.
 */
describe('the scene click and the dialog stub', () => {
  it('the stub answers a folder pick with a path and a grant', async () => {
    await expect(invoke('dialog_directory')).resolves.toEqual({
      path: '/Users/ada/Exports',
      grant: 'mock-dir-grant'
    });
  });

  it('clicks an enabled control at once', async () => {
    const button = document.createElement('button');
    const onClick = vi.fn();
    button.addEventListener('click', onClick);
    await clickWhenEnabled(button, '#go');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('waits for a control that becomes enabled, then clicks it', async () => {
    const button = document.createElement('button');
    button.disabled = true;
    const onClick = vi.fn();
    button.addEventListener('click', onClick);
    setTimeout(() => {
      button.disabled = false;
    }, 60);
    await clickWhenEnabled(button, '#go', 2_000);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('throws when the control is still disabled at the deadline', async () => {
    const button = document.createElement('button');
    button.disabled = true;
    const error = await rejection(clickWhenEnabled(button, '#export-start', 100));
    expect(String(error)).toContain('#export-start is disabled');
  });
});
