/**
 * The PostgreSQL locator: the durable name of a database object. A cache row, a pin and an activity target name an object by it.
 * The strict schema and the hashed keys are `sidecar/providers/postgresql/contract/postgresqlLocator.ts`; the key's text is
 * here, so the renderer derives the same key.
 *
 * Identifiers keep their exact spelling: no case change, no Unicode change, no split on dots. A
 * routine's identity is its input types, by namespace and name, in `pg_proc.proargtypes` order
 * without the output-only parameters.
 */

export type PostgresqlRelationKind = 'table' | 'view' | 'materialized-view' | 'foreign-table';

export type PostgresqlSchemaObjectKind =
  PostgresqlRelationKind | 'sequence' | 'type' | 'function' | 'procedure';

/** A type by its schema and name, never by OID or formatted text. */
export interface PostgresqlTypeName {
  schema: string;
  name: string;
}

export type PostgresqlLocator =
  | { version: 1; providerId: 'postgresql'; kind: 'database'; database: string }
  | { version: 1; providerId: 'postgresql'; kind: 'schema'; database: string; schema: string }
  | {
      version: 1;
      providerId: 'postgresql';
      kind: PostgresqlRelationKind | 'sequence' | 'type';
      database: string;
      schema: string;
      name: string;
    }
  | {
      version: 1;
      providerId: 'postgresql';
      kind: 'function' | 'procedure';
      database: string;
      schema: string;
      name: string;
      inputTypes: PostgresqlTypeName[];
    };

/** A schema object's locator: anything but a database or a schema. */
export type PostgresqlSchemaObjectLocator = Exclude<
  PostgresqlLocator,
  { kind: 'database' | 'schema' }
>;

/**
 * The canonical JSON a locator key hashes: `[1,providerId,kind,database,schemaOrNull,nameOrNull]`,
 * and a routine's input types as `[[schema,name],...]`.
 */
export function locatorKeyText(locator: PostgresqlLocator): string {
  const schema = locator.kind === 'database' ? null : locator.schema;
  const name = locator.kind === 'database' || locator.kind === 'schema' ? null : locator.name;
  const tuple: unknown[] = [1, locator.providerId, locator.kind, locator.database, schema, name];
  if (locator.kind === 'function' || locator.kind === 'procedure') {
    tuple.push(locator.inputTypes.map((type) => [type.schema, type.name]));
  }
  return JSON.stringify(tuple);
}
