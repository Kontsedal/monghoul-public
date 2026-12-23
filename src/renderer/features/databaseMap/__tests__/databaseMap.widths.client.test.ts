import { fitToolbar } from '@renderer/features/databaseMap/databaseMap.widths';
import { describe, expect, it } from 'vitest';

/** What the Database Map toolbar gives up as it narrows. */
describe('fitToolbar', () => {
  it('drops the scan settings words first, then the status line, then the labels', () => {
    const tiers = [2000, 1200, 1000, 600].map((width) => fitToolbar(width));
    expect(tiers).toEqual([
      { showSettingsText: true, showStatus: true, showLabels: true },
      { showSettingsText: false, showStatus: true, showLabels: true },
      { showSettingsText: false, showStatus: false, showLabels: true },
      { showSettingsText: false, showStatus: false, showLabels: false }
    ]);
  });

  it('shows the whole row before the first measurement', () => {
    expect(fitToolbar(0)).toEqual({ showSettingsText: true, showStatus: true, showLabels: true });
  });
});
