import { analyzeQuery } from '@renderer/editor/mongodb/parse/analyzeQuery';
import { describe, expect, it } from 'vitest';

describe('analyzeQuery — library call detection', () => {
  it('detects lodash call', () => {
    const text = '_.groupBy(arr, ';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
  });

  it('detects dayjs chain', () => {
    const text = 'dayjs().add(1, ';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
  });

  it('detects faker call', () => {
    const text = 'faker.person.firstName(';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
  });

  it('detects luxon chain', () => {
    const text = 'luxon.DateTime.fromISO(';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
  });

  it('does not flag MongoDB calls', () => {
    const text = 'db.collection("users").find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(false);
  });

  it('skips further analysis when in library call', () => {
    const text = '_.groupBy(db.collection("x").find(';
    const result = analyzeQuery(text, text.length);
    expect(result.insideLibraryCall).toBe(true);
    // Context should be default 'none' since we bailed early
    expect(result.context.type).toBe('none');
  });
});

describe('analyzeQuery — MongoDB context', () => {
  it('detects find method', () => {
    const text = 'db.collection("users").find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('find');
    expect(result.context.type).toBe('query');
    expect(result.context.argIndex).toBe(0);
  });

  it('detects find second argument as an OPTIONS document', () => {
    // Not a projection: that is mongosh's spelling, and this sandbox is the Node driver, where
    // the second argument is an options bag. `dbProxy.ts` refuses a bare projection there.
    const text = 'db.collection("users").find({ status: "active" }, { ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('find');
    expect(result.context.type).toBe('options');
    expect(result.context.argIndex).toBe(1);
  });

  it('detects updateOne first arg as query', () => {
    const text = 'db.collection("users").updateOne({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('updateOne');
    expect(result.context.type).toBe('query');
    expect(result.context.argIndex).toBe(0);
  });

  it('detects updateOne second arg as update', () => {
    const text = 'db.collection("users").updateOne({ _id: 1 }, { ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('updateOne');
    expect(result.context.type).toBe('update');
  });

  it('detects aggregate', () => {
    const text = 'db.collection("users").aggregate([ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('aggregate');
    expect(result.context.type).toBe('aggregation');
  });

  it('detects insertOne', () => {
    const text = 'db.collection("users").insertOne({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('insertOne');
    expect(result.context.type).toBe('insert');
  });

  it('detects distinct first arg as fieldName', () => {
    const text = 'db.collection("users").distinct("';
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('distinct');
    expect(result.context.type).toBe('fieldName');
  });
});

describe('analyzeQuery — collection name', () => {
  it('extracts collection name from db.collection()', () => {
    const text = 'db.collection("users").find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.collectionName).toBe('users');
  });

  it('extracts from db.getCollection()', () => {
    const text = 'db.getCollection("orders").find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.collectionName).toBe('orders');
  });

  it('returns null when no collection call found', () => {
    const text = 'someObj.find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.collectionName).toBeNull();
  });
});

describe('analyzeQuery — inObject / inArray', () => {
  it('detects inObject', () => {
    const text = 'db.collection("x").find({ status: ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.inObject).toBe(true);
  });

  it('detects inArray in pipeline', () => {
    const text = 'db.collection("x").aggregate([ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.inArray).toBe(true);
  });
});

describe('analyzeQuery — stage type', () => {
  it('detects $match stage', () => {
    const text = 'db.collection("x").aggregate([ { $match: { ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.currentStageType).toBe('$match');
  });

  it('detects $group stage', () => {
    const text = 'db.collection("x").aggregate([ { $group: { _id: ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.currentStageType).toBe('$group');
  });

  it('null when not in aggregation', () => {
    const text = 'db.collection("x").find({ status: ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.currentStageType).toBeNull();
  });
});

describe('analyzeQuery — pipeline', () => {
  it('detects inPipeline', () => {
    const text = 'db.collection("x").aggregate([ { $match: {} }, ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.inPipeline).toBe(true);
  });

  it('not inPipeline for non-aggregate', () => {
    const text = 'db.collection("x").find([ ';
    const result = analyzeQuery(text, text.length);
    expect(result.context.inPipeline).toBe(false);
  });
});

describe('analyzeQuery — prior stages', () => {
  it('extracts prior stages in aggregate', () => {
    const text = `db.collection("x").aggregate([
      { $match: { status: "active" } },
      { $group: { _id: "$dept", total: { $sum: 1 } } },
      { $`;
    const result = analyzeQuery(text, text.length);
    expect(result.priorStages).not.toBeNull();
    expect(result.priorStages!.length).toBeGreaterThanOrEqual(2);
  });

  it('null for non-aggregate', () => {
    const text = 'db.collection("x").find({ ';
    const result = analyzeQuery(text, text.length);
    expect(result.priorStages).toBeNull();
  });
});

describe('analyzeQuery — user variables', () => {
  it('extracts $let variables', () => {
    const text = `db.collection("x").aggregate([
      { $project: {
        total: {
          $let: { vars: { price: "$amount" }, in: "$$" }
        }
      }}
    ])`;
    const result = analyzeQuery(text, text.length);
    expect(result.userVariables.some((v) => v.name === '$$price')).toBe(true);
  });

  it('empty for no variables', () => {
    const text = 'db.collection("x").find({ status: "active" })';
    const result = analyzeQuery(text, text.length);
    expect(result.userVariables).toEqual([]);
  });
});

describe('analyzeQuery — edge cases', () => {
  it('handles empty input', () => {
    const result = analyzeQuery('', 0);
    expect(result.context.type).toBe('none');
    expect(result.insideLibraryCall).toBe(false);
  });

  it('handles cursor at start', () => {
    const text = 'db.collection("x").find({ })';
    const result = analyzeQuery(text, 0);
    // At offset 0, cursor is at 'd' of 'db' — still inside the call expression AST
    // The method is detected since the entire expression wraps the cursor
    expect(result.insideLibraryCall).toBe(false);
  });

  it('handles code with block comments', () => {
    const text = `/* find users */ db.collection("users").find({ status: "active" `;
    const result = analyzeQuery(text, text.length);
    expect(result.context.method).toBe('find');
  });
});
