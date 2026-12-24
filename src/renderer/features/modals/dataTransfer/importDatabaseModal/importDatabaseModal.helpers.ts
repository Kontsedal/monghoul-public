/**
 * Pure derivations for the import-database modal: the connection's label, its database names and
 * the breadcrumb. They stay testable without React or a tRPC client; the reads live in the
 * controller.
 */

export interface BreadcrumbSegment {
  label: string;
  highlight?: boolean;
}

/** A connection as far as this modal cares: a name. */
export interface ConnectionShape {
  name?: string;
}

/** The names of a cached databases listing. */
export function databaseNames(listing: { items: { name: string }[] } | undefined): string[] {
  return listing?.items.map((db) => db.name) ?? [];
}

/** The connection's own label, falling back to its id when it isn't loaded yet. */
export function connectionLabel(
  connection: ConnectionShape | undefined,
  connectionId: string
): string {
  return connection?.name || connectionId;
}

/** Connection, then the target database once one is chosen. */
export function breadcrumbFor(label: string, dbName: string): BreadcrumbSegment[] {
  const segments: BreadcrumbSegment[] = [{ label }];
  if (dbName) segments.push({ label: dbName, highlight: true });
  return segments;
}
