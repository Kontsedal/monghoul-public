import {
  canonicalBody,
  describesSamePipeline,
  generatePipelineCode,
  keptCodeOf,
  type PipelineStage,
  parsePipelineCode,
  sameCodeText,
  stageOffsetInCode
} from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Mock formatCode so parsePipelineCode doesn't depend on Prettier at test time.
// The mock returns the input unchanged, unless a case sets `formatter.impl` to show that the kept
// code comes from the code as typed and not from the formatter's copy.
const formatter = vi.hoisted(() => ({
  impl: null as ((code: string) => Promise<string>) | null
}));
vi.mock('@renderer/editor/formatCode', () => ({
  formatCode: async (code: string) => (formatter.impl ? formatter.impl(code) : code)
}));

afterEach(() => {
  formatter.impl = null;
});

/** Build a PipelineStage with sensible defaults. */
function stage(operator: string, body: string, overrides?: Partial<PipelineStage>): PipelineStage {
  return {
    id: crypto.randomUUID(),
    operator,
    body,
    enabled: true,
    collapsed: false,
    ...overrides
  };
}

describe('generatePipelineCode', () => {
  it('generates code for an empty stage list', () => {
    const result = generatePipelineCode('orders', []);
    expect(result).toBe("db.collection('orders').aggregate([])");
  });

  it('generates code for a single $match stage', () => {
    const result = generatePipelineCode('users', [stage('$match', '{ status: "active" }')]);
    expect(result).toBe(
      `db.collection('users').aggregate([\n  { $match: { status: "active" } }\n])`
    );
  });

  it('generates code for multiple stages', () => {
    const result = generatePipelineCode('sales', [
      stage('$match', '{ year: 2024 }'),
      stage('$group', '{ _id: "$region", total: { $sum: "$amount" } }'),
      stage('$sort', '{ total: -1 }')
    ]);
    expect(result).toContain("db.collection('sales').aggregate([");
    expect(result).toContain('{ $match: { year: 2024 } }');
    expect(result).toContain('{ $group: { _id: "$region", total: { $sum: "$amount" } } }');
    expect(result).toContain('{ $sort: { total: -1 } }');
    expect(result).toContain('])');
  });

  it('excludes disabled stages', () => {
    const result = generatePipelineCode('items', [
      stage('$match', '{ active: true }'),
      stage('$sort', '{ price: 1 }', { enabled: false }),
      stage('$limit', '10')
    ]);
    expect(result).toContain('$match');
    expect(result).toContain('$limit');
    expect(result).not.toContain('$sort');
  });

  it('returns empty aggregate when all stages are disabled', () => {
    const result = generatePipelineCode('col', [
      stage('$match', '{}', { enabled: false }),
      stage('$sort', '{ x: 1 }', { enabled: false })
    ]);
    expect(result).toBe("db.collection('col').aggregate([])");
  });

  it('handles $lookup stage', () => {
    const body = `{
  from: "inventory",
  localField: "item",
  foreignField: "sku",
  as: "docs"
}`;
    const result = generatePipelineCode('orders', [stage('$lookup', body)]);
    expect(result).toContain('$lookup');
    expect(result).toContain('from: "inventory"');
  });

  it('handles $project stage', () => {
    const result = generatePipelineCode('users', [
      stage('$project', '{ name: 1, email: 1, _id: 0 }')
    ]);
    expect(result).toContain('$project');
    expect(result).toContain('name: 1');
  });

  it('handles $group stage', () => {
    const result = generatePipelineCode('events', [
      stage('$group', '{ _id: "$type", count: { $sum: 1 } }')
    ]);
    expect(result).toContain('$group');
    expect(result).toContain('$sum');
  });

  it('handles special characters in collection names', () => {
    const result = generatePipelineCode('my-collection.v2', []);
    expect(result).toBe("db.collection('my-collection.v2').aggregate([])");
  });

  it('handles collection name with single quotes', () => {
    const result = generatePipelineCode("it's", []);
    // A single quote in the name must not end the literal: `'it's'` is a syntax error.
    expect(result).toContain(`db.collection("it's")`);
  });

  it('trims whitespace from stage bodies', () => {
    const result = generatePipelineCode('col', [stage('$match', '  { x: 1 }  ')]);
    expect(result).toContain('{ $match: { x: 1 } }');
  });

  it('preserves stage order', () => {
    const result = generatePipelineCode('col', [
      stage('$match', '{ a: 1 }'),
      stage('$sort', '{ b: 1 }'),
      stage('$limit', '5')
    ]);
    const matchIdx = result.indexOf('$match');
    const sortIdx = result.indexOf('$sort');
    const limitIdx = result.indexOf('$limit');
    expect(matchIdx).toBeLessThan(sortIdx);
    expect(sortIdx).toBeLessThan(limitIdx);
  });
});

describe('parsePipelineCode', () => {
  // A `find()` chain is read as its pipeline (`findAsPipeline.client.test.ts`); other calls are not.
  it('returns null for code that is neither a pipeline nor a find() chain', async () => {
    const result = await parsePipelineCode("db.collection('users').countDocuments({})");
    expect(result).toBeNull();
  });

  it('returns null for completely invalid code', async () => {
    const result = await parsePipelineCode('hello world');
    expect(result).toBeNull();
  });

  it('returns null for empty string', async () => {
    const result = await parsePipelineCode('');
    expect(result).toBeNull();
  });

  it('parses empty pipeline', async () => {
    const result = await parsePipelineCode("db.collection('users').aggregate([])");
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('users');
    expect(result!.stages).toHaveLength(0);
  });

  it('parses single stage', async () => {
    const code = `db.collection('orders').aggregate([
  { $match: { status: "active" } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('orders');
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$match');
    expect(result!.stages[0]!.body).toContain('status');
    expect(result!.stages[0]!.enabled).toBe(true);
  });

  it('parses multiple stages', async () => {
    const code = `db.collection('sales').aggregate([
  { $match: { year: 2024 } },
  { $group: { _id: "$region", total: { $sum: "$amount" } } },
  { $sort: { total: -1 } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.stages).toHaveLength(3);
    expect(result!.stages[0]!.operator).toBe('$match');
    expect(result!.stages[1]!.operator).toBe('$group');
    expect(result!.stages[2]!.operator).toBe('$sort');
  });

  it('parses a space between aggregate and its parenthesis', async () => {
    // The collection regex accepts `aggregate\s*\(`, so the array locator must too. Unreachable
    // while Prettier reformats first, but the parser runs on the RAW string whenever the formatter
    // throws, which is the normal state of a half-typed tab.
    const code = `db.collection('orders').aggregate ([
  { $match: { status: "active" } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('orders');
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$match');
  });

  it('locates the pipeline of the FIRST aggregate call, not a later one', async () => {
    // Pinned so the index-based locator keeps agreeing with the regex on the first call.
    const code = `db.collection('orders').aggregate([{ $match: { a: 1 } }])`;
    const result = await parsePipelineCode(code);
    expect(result!.collectionName).toBe('orders');
    expect(result!.stages.map((s) => s.operator)).toEqual(['$match']);
  });

  it('parses db.name.aggregate() syntax', async () => {
    const code = `db.users.aggregate([
  { $match: { active: true } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('users');
    expect(result!.stages).toHaveLength(1);
  });

  it('parses db.getCollection() syntax', async () => {
    const code = `db.getCollection('my_collection').aggregate([
  { $match: {} }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('my_collection');
  });

  it('parses pipeline with explain suffix', async () => {
    const code = `db.collection('users').aggregate([
  { $match: { active: true } }
]).explain('executionStats')`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('users');
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$match');
  });

  it('assigns unique IDs to each stage', async () => {
    const code = `db.collection('col').aggregate([
  { $match: {} },
  { $sort: { x: 1 } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    const ids = result!.stages.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('sets all parsed stages as enabled and not collapsed', async () => {
    const code = `db.collection('col').aggregate([
  { $match: {} },
  { $limit: 10 }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    for (const s of result!.stages) {
      expect(s.enabled).toBe(true);
      expect(s.collapsed).toBe(false);
    }
  });

  it('parses stage with nested objects', async () => {
    const code = `db.collection('orders').aggregate([
  { $lookup: { from: "inventory", localField: "item", foreignField: "sku", as: "matched" } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$lookup');
    expect(result!.stages[0]!.body).toContain('from');
    expect(result!.stages[0]!.body).toContain('inventory');
  });

  it('parses stage with string values containing special characters', async () => {
    const code = `db.collection('logs').aggregate([
  { $match: { message: "it's a {test}" } }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$match');
  });

  it('parses collection name with double quotes', async () => {
    const code = `db.collection("my_col").aggregate([])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.collectionName).toBe('my_col');
    expect(result!.stages).toHaveLength(0);
  });

  describe('round-trip (generate then parse)', () => {
    it('round-trips empty pipeline', async () => {
      const code = generatePipelineCode('test', []);
      const parsed = await parsePipelineCode(code);
      expect(parsed).not.toBeNull();
      expect(parsed!.collectionName).toBe('test');
      expect(parsed!.stages).toHaveLength(0);
    });

    it('round-trips single $match stage', async () => {
      const original = [stage('$match', '{ status: "active" }')];
      const code = generatePipelineCode('users', original);
      const parsed = await parsePipelineCode(code);
      expect(parsed).not.toBeNull();
      expect(parsed!.collectionName).toBe('users');
      expect(parsed!.stages).toHaveLength(1);
      expect(parsed!.stages[0]!.operator).toBe('$match');
      expect(parsed!.stages[0]!.body).toContain('status');
    });

    it('round-trips multiple stages', async () => {
      const original = [
        stage('$match', '{ active: true }'),
        stage('$group', '{ _id: "$category", count: { $sum: 1 } }'),
        stage('$sort', '{ count: -1 }'),
        stage('$limit', '10')
      ];
      const code = generatePipelineCode('products', original);
      const parsed = await parsePipelineCode(code);
      expect(parsed).not.toBeNull();
      expect(parsed!.collectionName).toBe('products');
      expect(parsed!.stages).toHaveLength(4);
      expect(parsed!.stages.map((s) => s.operator)).toEqual([
        '$match',
        '$group',
        '$sort',
        '$limit'
      ]);
    });

    it('round-trips only enabled stages', async () => {
      const original = [
        stage('$match', '{ x: 1 }'),
        stage('$sort', '{ y: 1 }', { enabled: false }),
        stage('$limit', '5')
      ];
      const code = generatePipelineCode('col', original);
      const parsed = await parsePipelineCode(code);
      expect(parsed).not.toBeNull();
      // Disabled stage is excluded from generated code, so parse gives 2
      expect(parsed!.stages).toHaveLength(2);
      expect(parsed!.stages[0]!.operator).toBe('$match');
      expect(parsed!.stages[1]!.operator).toBe('$limit');
    });

    it('round-trips code that carries an explain call', async () => {
      // Nothing generates this any more, but the parser still has to read a pipeline a user typed
      // it onto.
      const original = [stage('$match', '{ a: 1 }')];
      const code = `${generatePipelineCode('col', original)}.explain('executionStats')`;
      expect(code).toContain('explain');
      const parsed = await parsePipelineCode(code);
      expect(parsed).not.toBeNull();
      expect(parsed!.collectionName).toBe('col');
      expect(parsed!.stages).toHaveLength(1);
      expect(parsed!.stages[0]!.operator).toBe('$match');
    });
  });

  it('handles extra whitespace around aggregate call', async () => {
    const code = `db.collection('col').aggregate(  [  ]  )`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.stages).toHaveLength(0);
  });

  it('returns null when no opening bracket is found', async () => {
    const code = `db.collection('col').aggregate()`;
    const result = await parsePipelineCode(code);
    expect(result).toBeNull();
  });

  it('returns null when bracket is unmatched', async () => {
    const code = `db.collection('col').aggregate([ { $match: {} }`;
    const result = await parsePipelineCode(code);
    expect(result).toBeNull();
  });

  it('handles multiline stage bodies', async () => {
    const code = `db.collection('orders').aggregate([
  {
    $group: {
      _id: "$region",
      totalSales: { $sum: "$amount" },
      avgPrice: { $avg: "$price" }
    }
  }
])`;
    const result = await parsePipelineCode(code);
    expect(result).not.toBeNull();
    expect(result!.stages).toHaveLength(1);
    expect(result!.stages[0]!.operator).toBe('$group');
    expect(result!.stages[0]!.body).toContain('totalSales');
    expect(result!.stages[0]!.body).toContain('avgPrice');
  });
});

/** The formatter the switch to the code editor runs. It throws on code that does not parse. */
async function realFormat(code: string): Promise<string> {
  const { formatCode } = await vi.importActual<typeof import('@renderer/editor/formatCode')>(
    '@renderer/editor/formatCode'
  );
  return formatCode(code);
}

describe('comments in a pipeline', () => {
  it('closes a stage whose body ends in a line comment on the next line', async () => {
    const code = generatePipelineCode('users', [
      stage('$match', '{ a: 1 } // only a'),
      stage('$limit', '5')
    ]);
    // On one line the comment swallowed the ` }`, and the code did not parse.
    expect(code).toContain('  { $match: { a: 1 } // only a\n  },');
    const formatted = await realFormat(code);
    expect(formatted).toContain('// only a');
    expect(formatted).toContain('$limit: 5');
  });

  it('writes the comments at the start of a body above the stage', () => {
    const code = generatePipelineCode('users', [
      stage('$match', '// paid only\n// and new\n{ paid: true }')
    ]);
    expect(code).toBe(
      "db.collection('users').aggregate([\n  // paid only\n  // and new\n  { $match: { paid: true } }\n])"
    );
  });

  it('opens a pipeline with a comment between its stages and keeps every comment', async () => {
    const code = [
      "db.collection('users').aggregate([",
      '  // paid only',
      '  { $match: { paid: true } }, // the index covers it',
      '  /* newest */',
      '  { $sort: { at: -1 } },',
      '  // done',
      '])'
    ].join('\n');
    const parsed = await parsePipelineCode(code);
    expect(parsed).not.toBeNull();
    expect(parsed!.stages.map((s) => s.body)).toEqual([
      '// paid only\n{ paid: true } // the index covers it',
      '/* newest */\n{ at: -1 }\n// done'
    ]);
  });

  it('round-trips the comments through the code editor', async () => {
    const stages = [
      stage('$match', '// paid only\n{ paid: true } // the index covers it'),
      stage('$sort', '/* newest */\n{ at: -1 }')
    ];
    formatter.impl = realFormat;
    const formatted = await realFormat(generatePipelineCode('users', stages));
    const parsed = await parsePipelineCode(formatted);
    expect(parsed).not.toBeNull();
    expect(await describesSamePipeline('users', stages, parsed!)).toBe(true);
    // And the code written from the parsed stages still holds every comment.
    const again = generatePipelineCode('users', parsed!.stages);
    for (const comment of ['// paid only', '// the index covers it', '/* newest */']) {
      expect(again).toContain(comment);
    }
  });

  it('does not open an array that holds comments and no stage', async () => {
    expect(
      await parsePipelineCode("db.collection('users').aggregate([\n  // later\n])")
    ).toBeNull();
  });
});

/**
 * The builder owns the collection name and the pipeline array. The rest of the code (an options
 * argument, a `.toArray()` or a statement around the call) is kept, so a builder edit does not
 * delete it from the tab's code.
 */
describe('the code the builder keeps', () => {
  it('generates the pipeline inside the kept code', () => {
    const code = generatePipelineCode('users', [stage('$match', '{ a: 1 }')], {
      before: 'const n = 5;\n',
      afterArray: ', { allowDiskUse: true }',
      after: '.toArray()'
    });
    expect(code).toBe(
      "const n = 5;\ndb.collection('users').aggregate([\n  { $match: { a: 1 } }\n], { allowDiskUse: true }).toArray()"
    );
  });

  it('keeps an options argument after the array', async () => {
    const parsed = await parsePipelineCode(
      "db.collection('users').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true })"
    );
    expect(parsed!.stages.map((s) => s.operator)).toEqual(['$match']);
    expect(parsed!.kept).toEqual({ before: '', afterArray: ', { allowDiskUse: true }', after: '' });
  });

  it('keeps a .toArray() chain after the call', async () => {
    const parsed = await parsePipelineCode(
      "db.collection('users').aggregate([{ $match: { a: 1 } }]).toArray()"
    );
    expect(parsed!.stages).toHaveLength(1);
    expect(parsed!.kept.after).toBe('.toArray()');
  });

  it('reads a chain the formatter put on lines of its own', async () => {
    // The shape Prettier gives `aggregate([…]).toArray()`: a formatted chain must still parse, or
    // the builder opens empty.
    const parsed = await parsePipelineCode(
      "db.collection('users')\n  .aggregate([{ $match: { a: 1 } }])\n  .toArray();"
    );
    expect(parsed!.collectionName).toBe('users');
    expect(parsed!.stages.map((s) => s.operator)).toEqual(['$match']);
    expect(parsed!.kept.after).toBe('\n  .toArray();');
  });

  it('keeps the statements before and after the call', async () => {
    const parsed = await parsePipelineCode(
      "const since = new Date('2024-01-01');\ndb.collection('users').aggregate([{ $match: { at: { $gt: since } } }]);\nprint('done');"
    );
    expect(parsed!.stages[0]!.body).toBe('{ at: { $gt: since } }');
    expect(parsed!.kept.before).toBe("const since = new Date('2024-01-01');\n");
    expect(parsed!.kept.after).toBe(";\nprint('done');");
  });

  it('keeps the code as it was typed, not as the formatter wrote it', async () => {
    formatter.impl = async (code) => `${code.replace(/'/g, '"')};`;
    const parsed = await parsePipelineCode(
      "db.collection('users').aggregate([{ $match: { a: 'x' } }], { comment: 'mine' })"
    );
    // The stage body is the formatted one, and the code around it is the typed one.
    expect(parsed!.stages[0]!.body).toBe('{ a: "x" }');
    expect(parsed!.kept).toEqual({ before: '', afterArray: ", { comment: 'mine' }", after: '' });
  });

  it('does not end the array or the call at a bracket in a string, a comment or a regex', async () => {
    const parsed = await parsePipelineCode(
      "db.collection('users').aggregate([{ $match: { a: /]/, b: ')' } }], /* ) */ { comment: 'a ] b' }).toArray()"
    );
    expect(parsed!.stages).toHaveLength(1);
    expect(parsed!.stages[0]!.body).toBe("{ a: /]/, b: ')' }");
    expect(parsed!.kept.afterArray).toBe(", /* ) */ { comment: 'a ] b' }");
    expect(parsed!.kept.after).toBe('.toArray()');
  });

  it('does not parse a pipeline it cannot write back whole', async () => {
    for (const code of [
      "db.collection('users').aggregate(pipeline)",
      "db.collection('users').aggregate(/* why */ [{ $limit: 5 }])",
      "db.collection('users').aggregate([matchStage, { $limit: 5 }])",
      "db.collection('users').aggregate([...stages])",
      "db.collection('users').aggregate([{ foo: 1 }, { $limit: 5 }])"
    ]) {
      expect(await parsePipelineCode(code), code).toBeNull();
    }
  });

  it('agrees with sameCodeText on its own output after the switch formats it', async () => {
    // The seed's synchronous check. The saved stages hold no kept code, so they match the tab's
    // code only with the kept code read back out of it.
    const { formatCode } = await vi.importActual<typeof import('@renderer/editor/formatCode')>(
      '@renderer/editor/formatCode'
    );
    const saved = [stage('$match', '{ a: 1 }'), stage('$limit', '5', { enabled: false })];
    const kept = { before: 'const n = 1;\n', afterArray: ', { allowDiskUse: true }', after: '' };
    const formatted = await formatCode(generatePipelineCode('users', saved, kept));
    expect(formatted).toContain('allowDiskUse');
    expect(
      sameCodeText(generatePipelineCode('users', saved, keptCodeOf(formatted)), formatted)
    ).toBe(true);
    expect(sameCodeText(generatePipelineCode('users', saved), formatted)).toBe(false);
  });

  it('finds no kept code where there is no aggregate call', () => {
    expect(keptCodeOf("db.collection('users').find({})")).toBeUndefined();
  });
});

describe('canonicalBody', () => {
  it('ignores whitespace, the quote character, quoted identifier keys and trailing commas', () => {
    expect(canonicalBody('{\n  "a": \'x\',\n  b: [1, 2,],\n}')).toBe(
      canonicalBody('{ a: "x", b: [1, 2] }')
    );
  });

  it('keeps what an edit changes: a value, a comment, whitespace inside a string, a non-identifier key', () => {
    expect(canonicalBody('{ a: 1 }')).not.toBe(canonicalBody('{ a: 2 }'));
    expect(canonicalBody('{ a: 1 }')).not.toBe(canonicalBody('{ a: 1 /* why */ }'));
    expect(canonicalBody("{ a: 'x y' }")).not.toBe(canonicalBody("{ a: 'xy' }"));
    expect(canonicalBody('{ "a-b": 1 }')).toBe('{"a-b":1}');
  });

  it('keeps a regex literal as written, spaces and quotes included', () => {
    expect(canonicalBody('{ name: /a b/ }')).not.toBe(canonicalBody('{ name: /ab/ }'));
    expect(canonicalBody("{ a: /it's/, b: 'x y' }")).not.toBe(
      canonicalBody("{ a: /it's/, b: 'xy' }")
    );
    expect(canonicalBody('{ a: /x/i }')).toBe(canonicalBody('{a:/x/i}'));
  });

  it('reads a slash after a value as a division, not a regex', () => {
    expect(canonicalBody('{ n: 10 / 2, s: "a b" }')).toBe(canonicalBody('{n:10/2,s:"a b"}'));
  });

  it('drops a trailing comma only outside strings and comments', () => {
    expect(canonicalBody("{ a: 'a,}' }")).not.toBe(canonicalBody("{ a: 'a}' }"));
    expect(canonicalBody('{ a: 1 /* x,*/ }')).not.toBe(canonicalBody('{ a: 1 /* x*/ }'));
  });

  it('keeps a line comment apart from the code after it', () => {
    expect(canonicalBody('{ a: 1, // why\n b: 2 }')).not.toBe(
      canonicalBody('{ a: 1, // whyb: 2\n }')
    );
  });
});

describe('describesSamePipeline', () => {
  it('is true when only formatting and skipped stages differ', async () => {
    const saved = [stage('$match', '{ a: 1 }'), stage('$limit', '10', { enabled: false })];
    const parsed = await parsePipelineCode(
      'db.collection("users").aggregate([\n  { $match: {\n    "a": 1,\n  } }\n])'
    );
    expect(await describesSamePipeline('users', saved, parsed!)).toBe(true);
  });

  it('is true when only the code around the pipeline differs', async () => {
    // The seed takes the kept code from the code, so it is not part of the comparison.
    const saved = [stage('$match', '{ a: 1 }')];
    const parsed = await parsePipelineCode(
      "db.collection('users').aggregate([{ $match: { a: 1 } }], { allowDiskUse: true }).toArray()"
    );
    expect(await describesSamePipeline('users', saved, parsed!)).toBe(true);
  });

  it('is false when a body, an operator, the stage count or the collection differs', async () => {
    const saved = [stage('$match', '{ a: 1 }')];
    for (const code of [
      "db.collection('users').aggregate([{ $match: { a: 2 } }])",
      "db.collection('users').aggregate([{ $sort: { a: 1 } }])",
      "db.collection('users').aggregate([{ $match: { a: 1 } }, { $limit: 5 }])",
      "db.collection('orders').aggregate([{ $match: { a: 1 } }])"
    ]) {
      const parsed = await parsePipelineCode(code);
      expect(await describesSamePipeline('users', saved, parsed!), code).toBe(false);
    }
  });

  it('is false when the code editor changed a regex or a string with a comma in it', async () => {
    for (const [body, code] of [
      ['{ name: /a b/ }', "db.collection('users').aggregate([{ $match: { name: /ab/ } }])"],
      ["{ s: 'a,}' }", "db.collection('users').aggregate([{ $match: { s: 'a}' } }])"]
    ] as const) {
      const parsed = await parsePipelineCode(code);
      expect(await describesSamePipeline('users', [stage('$match', body)], parsed!), code).toBe(
        false
      );
    }
  });
});

describe('sameCodeText', () => {
  it('treats the builder output and a reformatted copy of it as the same code', () => {
    const generated = generatePipelineCode('users', [stage('$match', '{ a: 1 }')]);
    expect(
      sameCodeText(
        generated,
        'db.collection("users").aggregate([\n  {\n    $match: { a: 1 },\n  },\n]);'
      )
    ).toBe(true);
    expect(
      sameCodeText(generated, "db.collection('users').aggregate([{ $match: { a: 2 } }])")
    ).toBe(false);
  });
});

describe('stageOffsetInCode', () => {
  const code = [
    'const n = 1;',
    "db.collection('users').aggregate([",
    '  // first',
    "  { $match: { a: '}' } },",
    '  /* second */ { $facet: { x: [{ $limit: 1 }] } },',
    '  { $limit: 5 }',
    '])'
  ].join('\n');

  it('finds where each stage starts, past comments and brackets in strings', () => {
    expect(code.slice(stageOffsetInCode(code, 0)!)).toMatch(/^\{ \$match/);
    expect(code.slice(stageOffsetInCode(code, 1)!)).toMatch(/^\{ \$facet/);
    expect(code.slice(stageOffsetInCode(code, 2)!)).toMatch(/^\{ \$limit: 5/);
  });

  it('finds nothing past the last stage, or without an aggregate call', () => {
    expect(stageOffsetInCode(code, 3)).toBeNull();
    expect(stageOffsetInCode("db.collection('users').find({})", 0)).toBeNull();
    expect(
      stageOffsetInCode("db.collection('users').aggregate([stage, { $limit: 1 }])", 1)
    ).toBeNull();
  });
});
