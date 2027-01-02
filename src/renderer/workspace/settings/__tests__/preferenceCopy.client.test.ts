import {
  PREFERENCE_COPY,
  SCHEMA_SAMPLE_OPTIONS,
  SCHEMA_SAMPLE_SIZES
} from '@renderer/workspace/settings/preferenceCopy';
import { describe, expect, it } from 'vitest';

/**
 * The settings drawer takes its names from this table. The labels are pinned here, so a rename is a visible edit
 * (`docs/first-run.md` and `CONTRIBUTING.md` use it as their worked example).
 */
describe('PREFERENCE_COPY', () => {
  it('names each setting exactly once, in full', () => {
    expect(PREFERENCE_COPY.tips.label).toBe('Show contextual tips');
    expect(PREFERENCE_COPY.autoUpdate.label).toBe('Automatic updates');
    expect(PREFERENCE_COPY.autoSchema.label).toBe('Auto schema analysis');
    expect(PREFERENCE_COPY.schemaSampleSize.label).toBe('Schema sample size');
  });

  it('derives the sample-size options from one list', () => {
    expect(SCHEMA_SAMPLE_SIZES).toEqual([50, 100, 500]);
    expect(SCHEMA_SAMPLE_OPTIONS).toEqual([
      { value: '50', label: '50' },
      { value: '100', label: '100' },
      { value: '500', label: '500' }
    ]);
  });
});
