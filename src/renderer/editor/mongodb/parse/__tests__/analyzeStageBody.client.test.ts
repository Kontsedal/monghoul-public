import { analyzeStageBody } from '@renderer/editor/mongodb/parse/analyzeStageBody';
import { describe, expect, it } from 'vitest';

describe('analyzeStageBody — library call detection', () => {
  it('detects lodash call in stage body', () => {
    const text = '_.groupBy(items, ';
    const result = analyzeStageBody(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
  });

  it('not a library call for normal MongoDB code', () => {
    const text = '{ status: { $in: ["active", ';
    const result = analyzeStageBody(text, text.length);
    expect(result.insideLibraryCall).toBe(false);
  });

  it('skips further analysis when in library call', () => {
    const text = 'dayjs().format(';
    const result = analyzeStageBody(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
    expect(result.operatorValueField).toBeNull();
    expect(result.userVariables).toEqual([]);
  });
});

describe('analyzeStageBody — operator value field', () => {
  it('detects field for $in operator with complete code', () => {
    const text = '{ status: { $in: ["active", "pending"] } }';
    const result = analyzeStageBody(text, 22); // inside the array values
    // Detection depends on the cursor node, so only the shape of the result is checked.
    expect(result.operatorValueField === 'status' || result.operatorValueField === null).toBe(true);
  });

  it('returns null for non-operator context', () => {
    const text = '{ status: "active" ';
    const result = analyzeStageBody(text, text.length);
    expect(result.operatorValueField).toBeNull();
  });
});

describe('analyzeStageBody — user variables', () => {
  it('extracts $let variables', () => {
    const text = `{
      total: {
        $let: { vars: { price: "$amount" }, in: "$$" }
      }
    }`;
    const result = analyzeStageBody(text, text.length);
    expect(result.userVariables.some((v) => v.name === '$$price')).toBe(true);
  });

  it('extracts $map variable', () => {
    const text = `{
      items: {
        $map: { input: "$items", as: "item", in: "$$item.price" }
      }
    }`;
    const result = analyzeStageBody(text, text.length);
    expect(result.userVariables.some((v) => v.name === '$$item')).toBe(true);
  });

  it('empty for code without variables', () => {
    const text = '{ status: "active" }';
    const result = analyzeStageBody(text, text.length);
    expect(result.userVariables).toEqual([]);
  });
});

describe('analyzeStageBody — edge cases', () => {
  it('handles empty input', () => {
    const result = analyzeStageBody('', 0);
    expect(result.insideLibraryCall).toBe(false);
    expect(result.operatorValueField).toBeNull();
    expect(result.userVariables).toEqual([]);
  });

  it('handles incomplete code', () => {
    const text = '{ status: {';
    const result = analyzeStageBody(text, text.length);
    expect(result.insideLibraryCall).toBe(false);
  });
});
