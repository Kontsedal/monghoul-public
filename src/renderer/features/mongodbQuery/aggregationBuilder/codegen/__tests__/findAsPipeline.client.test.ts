import { findAsAggregateCode } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/findAsPipeline';
import { parsePipelineCode } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { describe, expect, it, vi } from 'vitest';

// The formatter is Prettier; the stages' bodies are compared as typed here.
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

/** The operator and body of each stage the builder would open with. */
async function stagesOf(code: string) {
  const parsed = await parsePipelineCode(code);
  return (
    parsed && {
      collection: parsed.collectionName,
      stages: parsed.stages.map((s) => [s.operator, s.body])
    }
  );
}

/**
 * Every collection tab opens with a `find()`. The builder reads the chain as the pipeline it
 * equals, instead of showing code it cannot read.
 */
describe('a find() chain opens in the builder as its pipeline', () => {
  it("reads a new tab's code: an empty filter and projection write no stage", async () => {
    const code =
      "db.collection('activity')\n  .find({})\n  .project({})\n  .sort({ _id: -1 })\n  .limit(100);";
    expect(await stagesOf(code)).toEqual({
      collection: 'activity',
      stages: [
        ['$sort', '{ _id: -1 }'],
        ['$limit', '100']
      ]
    });
  });

  it("puts the stages in a cursor's order, whatever order the chain names them", async () => {
    const code =
      "db.orders.find({ status: 'paid' }, { total: 1 }).limit(10).skip(20).sort({ total: -1 })";
    expect(await stagesOf(code)).toEqual({
      collection: 'orders',
      stages: [
        ['$match', "{ status: 'paid' }"],
        ['$sort', '{ total: -1 }'],
        ['$skip', '20'],
        ['$limit', '10'],
        ['$project', '{ total: 1 }']
      ]
    });
  });

  it('keeps the code around the chain, toArray() included', () => {
    expect(
      findAsAggregateCode("const rows = db.getCollection('a b').find({ x: 1 }).toArray();")
    ).toBe("const rows = db.collection('a b').aggregate([{ $match: { x: 1 } }]).toArray();");
  });

  it('reads limit(0) as no limit, and an empty find() as an empty pipeline', async () => {
    expect(await stagesOf('db.users.find().limit(0)')).toEqual({ collection: 'users', stages: [] });
  });

  it.each([
    ['a filter in a variable', 'db.users.find(filter)'],
    ['a method the pipeline does not hold', 'db.users.find({}).collation({ locale: "en" })'],
    ['a method after toArray()', 'db.users.find({}).toArray().map((d) => d._id)'],
    ['a method named twice', 'db.users.find({}).limit(5).limit(10)'],
    ['a limit that is not a number', 'db.users.find({}).limit(n)'],
    ['two projections', 'db.users.find({}, { a: 1 }).project({ b: 1 })'],
    ['$where, which $match refuses', 'db.users.find({ $where: "this.a > 1" })'],
    ['$near, which $match refuses', 'db.places.find({ loc: { $near: [0, 0] } })'],
    ['a projection operator', 'db.users.find({}, { tags: { $slice: 2 } })'],
    ['a positional projection', 'db.users.find({ "a.b": 1 }, { "a.$": 1 })'],
    ['a $natural sort', 'db.users.find({}).sort({ $natural: -1 })'],
    ['findOne', 'db.users.findOne({})'],
    ['countDocuments', 'db.users.countDocuments({})']
  ])('keeps the notice for %s', async (_case, code) => {
    expect(findAsAggregateCode(code)).toBeNull();
    expect(await parsePipelineCode(code)).toBeNull();
  });

  it('leaves an aggregate() call to the pipeline parser', () => {
    expect(findAsAggregateCode('db.users.aggregate([{ $match: {} }])')).toBeNull();
  });
});
