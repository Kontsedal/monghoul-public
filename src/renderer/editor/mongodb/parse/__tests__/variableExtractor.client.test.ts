import { extractUserVariables } from '@renderer/editor/mongodb/parse/variableExtractor';
import { describe, expect, it } from 'vitest';

describe('extractUserVariables', () => {
  it('extracts $let vars', () => {
    const text = `{
      $let: {
        vars: { price: "$amount", tax: 0.1 },
        in: { $multiply: ["$$price", { $add: [1, "$$tax"] }] }
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$price' && v.source === '$let')).toBe(true);
    expect(vars.some((v) => v.name === '$$tax' && v.source === '$let')).toBe(true);
  });

  it('handles $let with nested objects in var expressions (fixes regex bug)', () => {
    const text = `{
      $let: {
        vars: { x: { a: 1, b: { c: 2 } }, y: "$field" },
        in: "$$x"
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$x')).toBe(true);
    expect(vars.some((v) => v.name === '$$y')).toBe(true);
  });

  it('extracts $lookup let vars', () => {
    const text = `{
      $lookup: {
        from: "orders",
        let: { userId: "$_id", status: "$status" },
        pipeline: [],
        as: "orders"
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$userId' && v.source === '$lookup')).toBe(true);
    expect(vars.some((v) => v.name === '$$status' && v.source === '$lookup')).toBe(true);
  });

  it('handles $lookup let with nested expression values', () => {
    const text = `{
      $lookup: {
        from: "orders",
        let: { total: { $multiply: ["$price", "$qty"] } },
        pipeline: [],
        as: "orders"
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$total')).toBe(true);
  });

  it('extracts $map as variable', () => {
    const text = `{
      $map: {
        input: "$items",
        as: "item",
        in: { $multiply: ["$$item.price", "$$item.qty"] }
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$item' && v.source === '$map')).toBe(true);
  });

  it('extracts $filter as variable', () => {
    const text = `{
      $filter: {
        input: "$tags",
        as: "tag",
        cond: { $ne: ["$$tag", "deprecated"] }
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$tag' && v.source === '$filter')).toBe(true);
  });

  it('extracts $reduce implicit vars', () => {
    const text = `{
      $reduce: {
        input: "$items",
        initialValue: 0,
        in: { $add: ["$$value", "$$this.price"] }
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$this' && v.source === '$reduce')).toBe(true);
    expect(vars.some((v) => v.name === '$$value' && v.source === '$reduce')).toBe(true);
  });

  it('deduplicates variables', () => {
    const text = `{
      $let: { vars: { x: 1 }, in: { $let: { vars: { x: 2 }, in: "$$x" } } }
    }`;
    const vars = extractUserVariables(text);
    const xVars = vars.filter((v) => v.name === '$$x');
    expect(xVars.length).toBe(1);
  });

  it('handles empty input', () => {
    expect(extractUserVariables('')).toEqual([]);
  });

  it('handles input without variables', () => {
    expect(extractUserVariables('{ $match: { status: "active" } }')).toEqual([]);
  });

  it('does not extract $ prefixed var names', () => {
    // Keys starting with $ in vars object should be skipped
    const text = `{ $let: { vars: { x: 1 }, in: "$$x" } }`;
    const vars = extractUserVariables(text);
    expect(vars.every((v) => !v.name.startsWith('$$$'))).toBe(true);
  });

  it('extracts from multiple operators in same expression', () => {
    const text = `{
      $let: {
        vars: { total: "$amount" },
        in: {
          $map: {
            input: "$items",
            as: "item",
            in: { $multiply: ["$$total", "$$item.price"] }
          }
        }
      }
    }`;
    const vars = extractUserVariables(text);
    expect(vars.some((v) => v.name === '$$total')).toBe(true);
    expect(vars.some((v) => v.name === '$$item')).toBe(true);
  });

  it('$filter without as field — no variable extracted', () => {
    const vars = extractUserVariables(`{
      $filter: { input: "$items", cond: { $gt: ["$$this.price", 10] } }
    }`);
    // Without 'as', $filter uses $$this implicitly, but $$this is not extracted for $filter
    expect(vars.filter((v) => v.source === '$filter')).toEqual([]);
  });

  it('$map without as field — no variable extracted', () => {
    const vars = extractUserVariables(`{
      $map: { input: "$items", in: { $multiply: ["$$this.price", 2] } }
    }`);
    expect(vars.filter((v) => v.source === '$map')).toEqual([]);
  });

  it('$reduce with nested expressions', () => {
    const vars = extractUserVariables(`{
      $reduce: {
        input: "$items",
        initialValue: { total: 0, count: 0 },
        in: {
          total: { $add: ["$$value.total", "$$this.price"] },
          count: { $add: ["$$value.count", 1] }
        }
      }
    }`);
    expect(vars.some((v) => v.name === '$$this')).toBe(true);
    expect(vars.some((v) => v.name === '$$value')).toBe(true);
  });

  it('nested $let inside $map', () => {
    const vars = extractUserVariables(`{
      $map: {
        input: "$items",
        as: "item",
        in: {
          $let: {
            vars: { discounted: { $multiply: ["$$item.price", 0.9] } },
            in: "$$discounted"
          }
        }
      }
    }`);
    expect(vars.some((v) => v.name === '$$item')).toBe(true);
    expect(vars.some((v) => v.name === '$$discounted')).toBe(true);
  });

  it('$lookup let with computed expression values', () => {
    const vars = extractUserVariables(`{
      $lookup: {
        from: "orders",
        let: { minDate: { $subtract: [new Date(), 86400000] } },
        pipeline: [],
        as: "recent"
      }
    }`);
    expect(vars.some((v) => v.name === '$$minDate')).toBe(true);
  });

  it('multiple $let blocks extract all variables', () => {
    const vars = extractUserVariables(`{
      $project: {
        a: { $let: { vars: { x: 1 }, in: "$$x" } },
        b: { $let: { vars: { y: 2 }, in: "$$y" } }
      }
    }`);
    expect(vars.some((v) => v.name === '$$x')).toBe(true);
    expect(vars.some((v) => v.name === '$$y')).toBe(true);
  });

  it('ignores $-prefixed keys inside vars (e.g. $literal)', () => {
    const vars = extractUserVariables(`{
      $let: { vars: { $invalid: 1, valid: 2 }, in: "$$valid" }
    }`);
    expect(vars.some((v) => v.name === '$$valid')).toBe(true);
    expect(vars.some((v) => v.name === '$$$invalid')).toBe(false);
  });
});
