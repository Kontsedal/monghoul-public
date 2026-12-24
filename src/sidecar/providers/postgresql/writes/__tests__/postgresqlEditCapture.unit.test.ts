import { describe, expect, it } from 'bun:test';
import {
  editFingerprint,
  insertDescriptor
} from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';

/**
 * The shape of the edit facts of a domain column: a domain's base type goes to the client beside
 * the domain's name, a column that is no domain sends none, and the base type does not change the
 * table's fingerprint, so a snapshot keeps its fingerprint.
 */

const RELATION = {
  oid: '16400',
  schema: 'sales',
  name: 'orders',
  relkind: 'r',
  relpersistence: 'p',
  has_rules: false,
  rls: false,
  force_rls: false,
  is_partition: false,
  inherits: false,
  system: false,
  can_select: true,
  can_insert: true,
  can_update: true,
  can_delete: true
};

const attribute = (attnum: number, name: string, type: string, baseType: string | null) => ({
  attnum,
  name,
  type,
  cast_type: type,
  type_oid: baseType === null ? 1082 : 90000 + attnum,
  typtype: baseType === null ? 'b' : 'd',
  typcategory: 'D',
  typnamespace: baseType === null ? 11 : 2200,
  not_null: false,
  has_default: false,
  default_expr: null,
  identity: '',
  generated: '',
  can_insert: true,
  can_update: true,
  enum_labels: null,
  base_type: baseType
});

const ATTRIBUTES = [
  attribute(1, 'shipped', 'public.ship_day', 'date'),
  attribute(2, 'placed', 'date', null)
];

describe('the edit facts of a domain column', () => {
  it('an insert field of a domain has the base type, and another field has no key for it', () => {
    const { fields } = insertDescriptor(RELATION as never, ATTRIBUTES as never, new Map());
    expect(fields[0]).toMatchObject({ name: 'shipped', type: 'public.ship_day', baseType: 'date' });
    expect(fields[1]).toMatchObject({ name: 'placed', type: 'date' });
    expect(Object.keys(fields[1]!)).not.toContain('baseType');
  });

  it('the base type does not change the fingerprint', () => {
    const key = { attnums: [], deferrable: false };
    const without = ATTRIBUTES.map(({ base_type: _base, ...rest }) => rest);
    expect(editFingerprint(RELATION as never, ATTRIBUTES as never, key)).toBe(
      editFingerprint(RELATION as never, without as never, key)
    );
  });
});
