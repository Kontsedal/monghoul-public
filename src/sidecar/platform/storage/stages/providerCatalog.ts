/**
 * Stage 12, `p01-provider-catalog`: the tables where non-MongoDB providers keep their catalog, pins
 * and write receipts.
 * - `provider_resources`: cached objects, one row per profile and locator key, at one configuration
 *   revision.
 * - `provider_catalog_scopes`: which listings the cache holds and their coverage (empty listings
 *   too), no resource copies; `filter` is the normalized `[1,kinds,showSystem]` JSON and
 *   `filter_key` its SHA-256, so overlapping scopes are found after a restart.
 * - `provider_pins`: pins by durable locator, with no foreign key to a cache row, so a refresh or
 *   dropped table never deletes a pin.
 * - `provider_write_receipts`: a write's identity and outcome; a deleted profile nulls
 *   `connection_id` while `target_connection_id` keeps the target, and no history clear deletes
 *   one. `command` is the tag (`INSERT`) and `affected_rows` a decimal count; no statement text.
 * MongoDB keeps its own cache and pins, so nothing is copied. Times are milliseconds. The DDL is
 * frozen here; a plain `CREATE TABLE`, so an existing table stops the stage with nothing changed.
 */
import type { MigrationStage } from './stage';

const PROVIDER_CATALOG_TABLES = [
  'provider_resources',
  'provider_catalog_scopes',
  'provider_pins',
  'provider_write_receipts'
] as const;

export const providerCatalogStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p01-provider-catalog',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(`
      CREATE TABLE provider_resources (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
        locator_version INTEGER NOT NULL,
        locator_key TEXT NOT NULL,
        locator TEXT NOT NULL,
        parent_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        metadata TEXT NOT NULL,
        observed_at INTEGER NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0,
        UNIQUE(connection_id, locator_key)
      );
      CREATE INDEX idx_provider_resources_parent
        ON provider_resources(connection_id, parent_key, kind, name);

      CREATE TABLE provider_catalog_scopes (
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
        parent_key TEXT NOT NULL,
        filter_key TEXT NOT NULL,
        filter TEXT NOT NULL,
        listing_generation INTEGER NOT NULL,
        coverage TEXT NOT NULL CHECK (coverage IN ('partial', 'complete', 'stale')),
        observed_at INTEGER NOT NULL,
        PRIMARY KEY (connection_id, parent_key, filter_key)
      );

      CREATE TABLE provider_pins (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        locator_version INTEGER NOT NULL,
        locator_key TEXT NOT NULL,
        locator TEXT NOT NULL,
        display_name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(connection_id, locator_key)
      );

      CREATE TABLE provider_write_receipts (
        operation_id TEXT PRIMARY KEY,
        connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
        provider_id TEXT NOT NULL,
        request_digest TEXT NOT NULL,
        submitted_digest TEXT NOT NULL,
        modified_by_user INTEGER NOT NULL DEFAULT 0 CHECK (modified_by_user IN (0, 1)),
        requester_id TEXT NOT NULL,
        target_connection_id TEXT NOT NULL,
        config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
        target_database TEXT NOT NULL,
        source_tab_id TEXT,
        origin TEXT NOT NULL CHECK (origin IN ('user', 'mcp')),
        phase TEXT NOT NULL CHECK (phase IN ('registered', 'executing', 'commit-pending', 'not-dispatched', 'committed', 'rolled-back', 'unknown')),
        command TEXT,
        affected_rows TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    return { created: [...PROVIDER_CATALOG_TABLES] };
  }
};
