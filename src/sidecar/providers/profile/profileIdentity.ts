/**
 * The identity part of the v2 profile decoder: a stored profile row's
 * provider and configuration revision. The profile repository decodes the rest of the row.
 *
 * The stage `m01-connections-identity` runs it over every row before it commits.
 */

export interface ProfileIdentity {
  providerId: string;
  configRevision: number;
}

/**
 * The identity of a stored row, or null when it is not one: a provider that is not a non-empty
 * string, or a revision that is not a whole number of at least 1. A provider this build does not
 * register is still an identity; the registry decides whether the row can be read.
 */
export function decodeProfileIdentity(row: {
  provider_id: unknown;
  config_revision: unknown;
}): ProfileIdentity | null {
  const providerId = row.provider_id;
  const configRevision = row.config_revision;
  if (typeof providerId !== 'string' || providerId.length === 0) return null;
  if (typeof configRevision !== 'number' || !Number.isInteger(configRevision)) return null;
  if (configRevision < 1) return null;
  return { providerId, configRevision };
}
