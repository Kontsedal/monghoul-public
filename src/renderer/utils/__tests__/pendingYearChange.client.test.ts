import { consumePendingYearChange, setPendingYearChange } from '@renderer/utils/pendingYearChange';
import { describe, expect, it } from 'vitest';

describe('the pending year change', () => {
  it('hands the change to one reader, then holds nothing', () => {
    expect(consumePendingYearChange()).toBeNull();
    setPendingYearChange({ from: 2020, to: 2024 });

    expect(consumePendingYearChange()).toEqual({ from: 2020, to: 2024 });
    expect(consumePendingYearChange()).toBeNull();
  });
});
