/**
 * The one copy of `bson` in the sidecar and in a script's worker: the copy the MongoDB driver
 * loads. An ESM `import … from 'bson'` loads `bson.node.mjs`, and the driver's `require` loads
 * `bson.cjs`. Their classes differ, so `instanceof` between a driver value and a class of the
 * other copy is false. Every sidecar module takes BSON from here; `bson.unit.test.ts` holds the rule.
 */
import type * as Bson from 'bson';

const bson = require('bson') as typeof Bson;

export const BSON = bson.BSON;
export const EJSON = bson.EJSON;
export const Binary = bson.Binary;
export type Binary = Bson.Binary;
export const Code = bson.Code;
export type Code = Bson.Code;
export const DBRef = bson.DBRef;
export type DBRef = Bson.DBRef;
export const Decimal128 = bson.Decimal128;
export type Decimal128 = Bson.Decimal128;
export const Double = bson.Double;
export type Double = Bson.Double;
export const Int32 = bson.Int32;
export type Int32 = Bson.Int32;
export const Long = bson.Long;
export type Long = Bson.Long;
export const MaxKey = bson.MaxKey;
export type MaxKey = Bson.MaxKey;
export const MinKey = bson.MinKey;
export type MinKey = Bson.MinKey;
export const ObjectId = bson.ObjectId;
export type ObjectId = Bson.ObjectId;
export const Timestamp = bson.Timestamp;
export type Timestamp = Bson.Timestamp;
export const UUID = bson.UUID;
export type UUID = Bson.UUID;
export type ObjectIdLike = Bson.ObjectIdLike;
export type DeserializeOptions = Bson.DeserializeOptions;
