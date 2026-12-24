import {
  readLookupBody,
  writeLookupField
} from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/lookupFields';
import { describe, expect, it } from 'vitest';

const TEMPLATE =
  '{\n  from: "collection",\n  localField: "_id",\n  foreignField: "refId",\n  as: "joined"\n}';

/** A pipeline `$lookup`, which the form must keep through an edit. */
const PIPELINE_LOOKUP = `{
  from: 'orders',
  let: { customer: '$_id' }, // the join key
  pipeline: [
    { $match: { $expr: { $eq: ['$customerId', '$$customer'] }, sku: /^KB-[0-9]+/ } },
    { $project: { total: 1, note: "a, b } c" } }
  ],
  as: 'orders'
}`;

describe('readLookupBody', () => {
  it('reads the four string fields of the stage template', () => {
    expect(readLookupBody(TEMPLATE)).toEqual({
      ok: true,
      values: { from: 'collection', localField: '_id', foreignField: 'refId', as: 'joined' },
      otherKeys: []
    });
  });

  it('names the keys the form does not show, and walks strings, comments and regexes inside them', () => {
    const reading = readLookupBody(PIPELINE_LOOKUP);
    expect(reading.ok).toBe(true);
    expect(reading.values).toEqual({
      from: 'orders',
      localField: '',
      foreignField: '',
      as: 'orders'
    });
    expect(reading.otherKeys).toEqual(['let', 'pipeline']);
  });

  it('reads quoted keys and both quote styles, escapes included', () => {
    const reading = readLookupBody(`{ "from": 'it\\'s', 'as': "say \\"hi\\"" }`);
    expect(reading.values.from).toBe("it's");
    expect(reading.values.as).toBe('say "hi"');
  });

  it('gives an empty value for a field that is not a plain string', () => {
    const reading = readLookupBody('{ from: 123, localField: null, foreignField: `tpl`, as: [] }');
    expect(reading.ok).toBe(true);
    expect(reading.values).toEqual({ from: '', localField: '', foreignField: '', as: '' });
  });

  it('is not ok for a body it cannot walk', () => {
    for (const body of [
      'not valid',
      '{ from: "a"',
      '{ from: "a" } extra',
      '{ ...base, from: "a" }',
      '{ [key]: "a" }',
      '{ from }',
      '[{ from: "a" }]',
      '{ from: "open }'
    ]) {
      expect(readLookupBody(body).ok, body).toBe(false);
    }
  });
});

describe('writeLookupField', () => {
  it('replaces a value in place and keeps its quote style', () => {
    expect(writeLookupField(TEMPLATE, 'from', 'customers')).toBe(
      '{\n  from: "customers",\n  localField: "_id",\n  foreignField: "refId",\n  as: "joined"\n}'
    );
    expect(writeLookupField("{ from: 'a', as: 'b' }", 'as', "it's")).toBe(
      "{ from: 'a', as: 'it\\'s' }"
    );
  });

  it('keeps let, pipeline, comments and formatting when a form field changes', () => {
    const next = writeLookupField(PIPELINE_LOOKUP, 'from', 'invoices')!;
    expect(next).toBe(PIPELINE_LOOKUP.replace("from: 'orders'", "from: 'invoices'"));
    expect(readLookupBody(next).otherKeys).toEqual(['let', 'pipeline']);
  });

  it('adds a missing key on its own line, after the last property', () => {
    const next = writeLookupField(PIPELINE_LOOKUP, 'localField', 'customerId')!;
    expect(next).toContain("as: 'orders',\n  localField: 'customerId'\n}");
    expect(readLookupBody(next).values.localField).toBe('customerId');
  });

  it('adds a key to a one-line body and to an empty one', () => {
    expect(writeLookupField('{ from: "a" }', 'as', 'b')).toBe('{ from: "a", as: "b" }');
    expect(writeLookupField('{}', 'from', 'a')).toBe('{ from: "a" }');
    expect(writeLookupField('{\n  \n}', 'from', 'a')).toBe('{\n  from: "a"\n}');
  });

  it('replaces a value that was not a string with a quoted one', () => {
    expect(writeLookupField('{ from: 123 }', 'from', 'a')).toBe('{ from: "a" }');
  });

  it('returns null for a body it cannot walk, so the caller leaves it alone', () => {
    expect(writeLookupField('not valid', 'from', 'a')).toBeNull();
  });

  it('keeps a comment after a value when the value changes', () => {
    expect(writeLookupField("{ from: 'orders' /* keep */, as: 'o' }", 'from', 'items')).toBe(
      "{ from: 'items' /* keep */, as: 'o' }"
    );
  });

  it('puts the comma for a new key before a line comment, not inside it', () => {
    const body = "{\n  from: 'orders', // the source\n  localField: 'id' // the join key\n}";
    expect(writeLookupField(body, 'as', 'o')).toBe(
      "{\n  from: 'orders', // the source\n  localField: 'id', // the join key\n  as: 'o'\n}"
    );
  });

  it('adds a new key after a block comment that spans lines, outside the comment', () => {
    const body = "{\n  from: 'orders' /* one\n  two */\n}";
    expect(writeLookupField(body, 'as', 'o')).toBe(
      "{\n  from: 'orders',\n  as: 'o' /* one\n  two */\n}"
    );
  });
});

describe('readLookupBody with comments after values', () => {
  it('reads a string value that a comment follows', () => {
    expect(readLookupBody("{ from: 'orders' /* keep */, as: 'o' // x\n}").values).toMatchObject({
      from: 'orders',
      as: 'o'
    });
  });
});
