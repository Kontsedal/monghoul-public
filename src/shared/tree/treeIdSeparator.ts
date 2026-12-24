/**
 * The separator of the parts of a sidebar node ID: ASCII Record Separator. The sidebar
 * (`utils/treeIds.ts`) and the catalog item ID (`providers/mongodb/mongoCatalog.ts`) share it, so the two
 * IDs stay equal.
 *
 * MongoDB allows this character in a collection name, and in a database name on Linux. A name
 * that holds it makes two IDs equal: database `a<RS>b` with collection `c`, and database `a` with
 * collection `b<RS>c`. The ambiguity is accepted, because no user types the character and the
 * server never parses an ID.
 */
export const TREE_ID_SEPARATOR = '\x1E';
