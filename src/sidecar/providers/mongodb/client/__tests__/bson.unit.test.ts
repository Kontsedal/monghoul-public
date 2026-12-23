import { describe, expect, it } from 'bun:test';
import * as one from '@sidecar/providers/mongodb/client/bson';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import * as driver from 'mongodb';

/**
 * The sidecar and a script's worker use one copy of `bson`: the driver's. An ESM import of `bson`
 * loads another copy, whose classes fail `instanceof` against the driver's values.
 */

/** Each class of the one copy, beside the driver's class of the same name. */
const CLASSES: Array<[string, unknown, unknown]> = [
  ['Binary', one.Binary, driver.Binary],
  ['Code', one.Code, driver.Code],
  ['DBRef', one.DBRef, driver.DBRef],
  ['Decimal128', one.Decimal128, driver.Decimal128],
  ['Double', one.Double, driver.Double],
  ['Int32', one.Int32, driver.Int32],
  ['Long', one.Long, driver.Long],
  ['MaxKey', one.MaxKey, driver.MaxKey],
  ['MinKey', one.MinKey, driver.MinKey],
  ['ObjectId', one.ObjectId, driver.ObjectId],
  ['Timestamp', one.Timestamp, driver.Timestamp],
  ['UUID', one.UUID, driver.UUID]
];

/** Whether `file` loads `bson` as a value: an ESM import, a re-export or an `import()`. */
const loadsBson = (file: SourceFile) =>
  file.imports.some(
    (each) => each.specifier === 'bson' && !each.typeOnly && each.kind !== 'require'
  );

describe('the one copy of bson', () => {
  it.each(CLASSES)('%s is the class the driver uses', (_name, ours, drivers) => {
    expect(ours).toBe(drivers);
  });

  it('a value the driver decodes is an instance of each class', () => {
    const bytes = driver.BSON.serialize({
      oid: new driver.ObjectId(),
      dec: driver.Decimal128.fromString('1.5'),
      long: driver.Long.fromNumber(5)
    });
    const doc = one.BSON.deserialize(bytes, { promoteLongs: false });
    expect(doc['oid']).toBeInstanceOf(driver.ObjectId);
    expect(doc['dec']).toBeInstanceOf(driver.Decimal128);
    expect(doc['long']).toBeInstanceOf(driver.Long);
  });

  it('no sidecar module loads the ESM copy of bson; the one copy requires the CJS one', () => {
    const files = readSources('src/sidecar');
    const owner = files.find(
      (file) => file.name === 'src/sidecar/providers/mongodb/client/bson.ts'
    );
    // The control: the matcher sees the owner's import of bson, and knows it is a type.
    expect(owner?.imports.filter((each) => each.specifier === 'bson')).toEqual([
      { specifier: 'bson', typeOnly: true, kind: 'static', names: [] },
      { specifier: 'bson', typeOnly: false, kind: 'require', names: ['*'] }
    ]);
    expect(files.filter(loadsBson).map((file) => file.name)).toEqual([]);
  });

  it('the check catches a value import, a re-export and an import() of bson', () => {
    const planted = (text: string) => loadsBson(sampleSource('src/sidecar/x.ts', text));
    expect(planted("import { ObjectId } from 'bson';")).toBe(true);
    expect(planted("export { Long } from 'bson';")).toBe(true);
    expect(planted("const b = await import('bson');")).toBe(true);
    expect(planted("import type { Document } from 'bson';")).toBe(false);
    expect(planted("const b = require('bson');")).toBe(false);
    expect(planted("// import { ObjectId } from 'bson';\nexport {};")).toBe(false);
  });
});
