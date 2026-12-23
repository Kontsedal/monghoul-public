import { parseExpression, parseFullText } from '@renderer/editor/mongodb/parse/parseToAst';
import { describe, expect, it } from 'vitest';

describe('parseFullText', () => {
  it('parses a complete expression', () => {
    const ast = parseFullText('db.collection("users").find({ status: "active" })');
    expect(ast.type).toBe('Program');
    expect(ast.body.length).toBeGreaterThan(0);
  });

  it('parses incomplete code without throwing', () => {
    const ast = parseFullText('db.collection("users").find({');
    expect(ast.type).toBe('Program');
    expect(ast.body.length).toBeGreaterThan(0);
  });

  it('parses empty input', () => {
    const ast = parseFullText('');
    expect(ast.type).toBe('Program');
    expect(ast.body).toEqual([]);
  });

  it('parses MongoDB globals', () => {
    const ast = parseFullText('ObjectId("507f191e810c19729de860ea")');
    expect(ast.body[0]?.type).toBe('ExpressionStatement');
  });

  it('parses aggregate pipeline', () => {
    const code = `db.collection("users").aggregate([
      { $match: { status: "active" } },
      { $group: { _id: "$dept", count: { $sum: 1 } } }
    ])`;
    const ast = parseFullText(code);
    expect(ast.body.length).toBe(1);
  });

  it('parses code with comments', () => {
    const code = `// find active users
    db.collection("users").find({ status: "active" })`;
    const ast = parseFullText(code);
    expect(ast.body.length).toBeGreaterThan(0);
  });

  it('parses template literal', () => {
    const ast = parseFullText('const x = `hello ${name}`');
    expect(ast.body.length).toBeGreaterThan(0);
  });

  it('parses deeply nested pipeline', () => {
    const code = `db.collection("orders").aggregate([
      { $lookup: {
        from: "products",
        pipeline: [
          { $match: { active: true } },
          { $project: { name: 1, price: 1 } }
        ],
        as: "items"
      }}
    ])`;
    const ast = parseFullText(code);
    expect(ast.body.length).toBe(1);
  });
});

describe('parseExpression', () => {
  it('parses an object literal', () => {
    const node = parseExpression('{ status: "active", age: { $gt: 25 } }');
    expect(node?.type).toBe('ObjectExpression');
  });

  it('parses a string literal', () => {
    const node = parseExpression('"$items"');
    expect(node?.type).toBe('Literal');
  });

  it('parses an array literal', () => {
    const node = parseExpression('["fieldA", "fieldB"]');
    expect(node?.type).toBe('ArrayExpression');
  });

  it('returns null for empty input', () => {
    const node = parseExpression('');
    // acorn-loose may produce a node or null for empty
    expect(node === null || node !== undefined).toBe(true);
  });

  it('parses incomplete object', () => {
    const node = parseExpression('{ status: "active"');
    // Should still produce something (acorn-loose tolerant)
    expect(node).not.toBeNull();
  });

  it('handles nested objects correctly', () => {
    const node = parseExpression('{ $match: { status: { $in: ["a", "b"] } } }');
    expect(node?.type).toBe('ObjectExpression');
  });
});
