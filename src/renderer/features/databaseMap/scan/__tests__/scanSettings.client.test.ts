import {
  DEADLINES,
  deadlineText,
  scanSettingsText,
  scanSettingsTitle
} from '@renderer/features/databaseMap/scan/scanSettings';
import { NO_DEADLINE } from '@shared/databaseMap/databaseMap';
import { describe, expect, it } from 'vitest';

/** The words the toolbar's scan settings state. */
describe('scanSettings', () => {
  it('states the time limit in short words', () => {
    expect(deadlineText(120)).toBe('2 min');
    expect(deadlineText(90)).toBe('90 s');
    expect(deadlineText(NO_DEADLINE)).toBe('No limit');
  });

  it('states the time limit and the sample size together', () => {
    expect(scanSettingsText({ sampleSize: 100, deadlineSeconds: 120, verify: true })).toBe(
      '2 min, 100 documents'
    );
    expect(scanSettingsText({ sampleSize: 1, deadlineSeconds: NO_DEADLINE, verify: true })).toBe(
      'No limit, 1 document'
    );
  });

  it('says the same in a sentence for the tooltip', () => {
    expect(scanSettingsTitle({ sampleSize: 50, deadlineSeconds: 300, verify: true })).toBe(
      'The next scan stops after 5 min, samples 50 documents per collection and checks references against the data'
    );
    expect(scanSettingsTitle({ sampleSize: 50, deadlineSeconds: NO_DEADLINE, verify: false })).toBe(
      'The next scan runs with no time limit, samples 50 documents per collection and does not check references against the data'
    );
  });

  it("uses a SQL map's words: values per line, and no check to name", () => {
    const options = { sampleSize: 100, deadlineSeconds: 120, verify: false };
    expect(scanSettingsText(options, 'values')).toBe('2 min, 100 values');
    expect(scanSettingsTitle(options, 'values')).toBe(
      'The next scan stops after 2 min and checks 100 values per line'
    );
  });

  it('says one document in the button and the tooltip, and one unit word for time', () => {
    const one = { sampleSize: 1, deadlineSeconds: 60, verify: true };
    expect(scanSettingsText(one)).toBe('1 min, 1 document');
    expect(scanSettingsTitle(one)).toBe(
      'The next scan stops after 1 min, samples 1 document per collection and checks references against the data'
    );
    expect(scanSettingsText(one, 'values')).toBe('1 min, 1 value');
    // The menu and the first-run screen use the same words as the button.
    expect(DEADLINES.map((d) => d.label)).toEqual([
      '1 min',
      '2 min',
      '5 min',
      '10 min',
      'No limit'
    ]);
  });

  it('names a scan with no check against the data, because the seed keeps it off', () => {
    expect(scanSettingsText({ sampleSize: 100, deadlineSeconds: 120, verify: false })).toBe(
      '2 min, 100 documents, no data check'
    );
  });
});
