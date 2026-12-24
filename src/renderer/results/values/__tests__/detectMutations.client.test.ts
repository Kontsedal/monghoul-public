import { looksLikeMutation } from '@renderer/results/values/detectMutations';
import { describe, expect, it } from 'vitest';

describe('looksLikeMutation', () => {
  describe('positives', () => {
    const positives = [
      "db.collection('x').updateOne({}, {})",
      "db.collection('x').updateMany({}, {})",
      "db.collection('x').deleteOne({})",
      "db.collection('x').deleteMany({})",
      "db.collection('x').replaceOne({}, {})",
      "db.collection('x').insertOne({})",
      "db.collection('x').insertMany([{}])",
      "db.collection('x').bulkWrite([])",
      "db.collection('x').findOneAndUpdate({}, {})",
      "db.collection('x').findOneAndDelete({})",
      "db.collection('x').findOneAndReplace({}, {})",
      "db.collection('x').drop()",
      "db.collection('x').dropIndex('a_1')",
      "db.collection('x').createIndex({ a: 1 })",
      "db.collection('x').createIndexes([])",
      "db.collection('x').rename('y')",
      "db.collection('x').aggregate([{ $match: {} }, { $out: 'out' }])",
      "db.collection('x').aggregate([{ $merge: { into: 't' } }])"
    ];
    for (const code of positives) {
      it(`flags: ${code}`, () => {
        expect(looksLikeMutation(code)).toBe(true);
      });
    }
  });

  describe('negatives', () => {
    const negatives = [
      "db.collection('x').find({})",
      "db.collection('x').find({}).limit(10)",
      "db.collection('x').find({}).sort({ _id: -1 }).skip(20)",
      "db.collection('x').findOne({})",
      "db.collection('x').countDocuments({})",
      "db.collection('x').estimatedDocumentCount()",
      "db.collection('x').distinct('field')",
      "db.collection('x').aggregate([{ $match: { x: 1 } }, { $group: { _id: null } }])",
      "db.collection('x').aggregate([{ $lookup: { from: 'y', as: 'y' } }])",
      ''
    ];
    for (const code of negatives) {
      it(`does not flag: ${code || '(empty)'}`, () => {
        expect(looksLikeMutation(code)).toBe(false);
      });
    }
  });

  it('handles undefined-ish input safely', () => {
    expect(looksLikeMutation('')).toBe(false);
    expect(looksLikeMutation(undefined as unknown as string)).toBe(false);
  });

  it('matches inside multi-statement scripts', () => {
    const script = `
      const targets = await db.collection('queue').find({ done: false }).toArray();
      await db.collection('queue').updateMany({ done: false }, { $set: { done: true } });
      return targets;
    `;
    expect(looksLikeMutation(script)).toBe(true);
  });
});
