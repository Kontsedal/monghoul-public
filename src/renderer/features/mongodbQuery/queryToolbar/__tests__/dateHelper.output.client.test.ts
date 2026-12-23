import { tokenizeDateCode } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.output';
import { describe, expect, it } from 'vitest';

/** The output panel colours each engine's date call as a function, ClickHouse's wider ones too. */
describe('tokenizeDateCode', () => {
  it("colours ClickHouse's Date32 and millisecond calls whole", () => {
    const fns = (code: string) =>
      tokenizeDateCode(code)
        .filter((token) => token.kind === 'fn')
        .map((token) => token.text);
    expect(fns("toDate32('1960-01-01')")).toEqual(['toDate32']);
    expect(fns("fromUnixTimestamp64Milli(-315619200000, 'UTC')")).toEqual([
      'fromUnixTimestamp64Milli'
    ]);
    expect(
      fns("column_name >= toDate('1970-01-01')\nAND column_name < toDate32('2149-06-07')")
    ).toEqual(['toDate', 'toDate32']);
  });
});
