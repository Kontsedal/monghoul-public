import type { Database } from 'bun:sqlite';
import { eq } from 'drizzle-orm';
import type { ResponseStorageConfig } from '../../operations/operationLogsRepository';
import type { DrizzleDB, DrizzleTransaction } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';
import { profileOfTreeId } from './expandedTreeItems';
import { ProviderUiStateRepository } from './providerUiState';
import { TreeVisibilityRepository } from './treeVisibility';

export type CollapsedSections = {
  favorites: boolean;
  pinned: boolean;
  connections: boolean;
};

import type { WindowBounds } from '@shared/types';

export type { WindowBounds };

/** User keybinding overrides: commandId -> custom chord strings, or null = unbound. */
export type KeybindingOverrides = Record<string, string[] | null>;

/** `set` and `remove` per command; other commands keep what is stored. */
export interface KeybindingOverridesChange {
  set: KeybindingOverrides;
  remove: string[];
}

/** UI feature visibility: featureId -> false to hide. Absent key = visible (default). */
export type FeatureVisibility = Record<string, boolean>;

export type UIStateData = {
  sidebarWidth: number;
  sidebarVisible: boolean;
  expandedTreeItems: string[];
  collapsedSections: CollapsedSections;
  mainWindowBounds?: WindowBounds;
};

const DEFAULT_UI_STATE: UIStateData = {
  sidebarWidth: 20,
  sidebarVisible: true,
  expandedTreeItems: [],
  collapsedSections: {
    favorites: false,
    pinned: false,
    connections: false
  },
  mainWindowBounds: undefined
};

/**
 * UIStateRepository
 * Manages UI layout state persistence (singleton pattern - single row with id=1)
 */
export class UIStateRepository {
  private db: DrizzleDB;
  /** A provider's per-connection UI state, in `kv`. */
  readonly providerState: ProviderUiStateRepository;
  /** The tree's Hide and Show Again, of every engine with a tree filter. */
  readonly treeVisibility: TreeVisibilityRepository;
  constructor(db: DrizzleDB) {
    this.db = db;
    this.providerState = new ProviderUiStateRepository(db);
    this.treeVisibility = new TreeVisibilityRepository(db, this.providerState);
  }

  /**
   * Get UI state (creates default if not exists)
   */
  async get(): Promise<UIStateData> {
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });

    if (!row) {
      // Create default state
      await this.db
        .insert(schema.uiState)
        .values({
          id: 1,
          sidebarWidth: DEFAULT_UI_STATE.sidebarWidth,
          expandedTreeItems: DEFAULT_UI_STATE.expandedTreeItems,
          collapsedSections: DEFAULT_UI_STATE.collapsedSections,
          telemetryEnabled: false,
          updatedAt: new Date()
        })
        .run();

      return DEFAULT_UI_STATE;
    }

    return {
      sidebarWidth: row.sidebarWidth ?? DEFAULT_UI_STATE.sidebarWidth,
      sidebarVisible: row.sidebarVisible ?? DEFAULT_UI_STATE.sidebarVisible,
      expandedTreeItems: (row.expandedTreeItems as string[]) ?? DEFAULT_UI_STATE.expandedTreeItems,
      collapsedSections:
        (row.collapsedSections as CollapsedSections) ?? DEFAULT_UI_STATE.collapsedSections,
      mainWindowBounds: (row.mainWindowBounds as WindowBounds) ?? DEFAULT_UI_STATE.mainWindowBounds
    };
  }

  /**
   * Update sidebar width (percentage)
   */
  async updateSidebarWidth(width: number): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        sidebarWidth: width,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async getSidebarVisible(): Promise<boolean> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.sidebarVisible ?? true;
  }

  async setSidebarVisible(visible: boolean): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        sidebarVisible: visible,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /**
   * Removes the expansion IDs that `remove` matches, inside the caller's transaction (a profile
   * delete). Writes only when an ID goes.
   */
  removeExpandedIn(tx: DrizzleTransaction, remove: (treeId: string) => boolean): void {
    const row = tx
      .select({ items: schema.uiState.expandedTreeItems })
      .from(schema.uiState)
      .where(eq(schema.uiState.id, 1))
      .get();
    // A stored value that is not a list of IDs has nothing to remove, and must not block a
    // profile delete.
    const items: unknown[] = Array.isArray(row?.items) ? row.items : [];
    const kept = items.filter((id) => typeof id !== 'string' || !remove(id));
    if (kept.length === items.length) return;
    tx.update(schema.uiState)
      .set({ expandedTreeItems: kept, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /**
   * Update expanded tree item IDs. An ID of a profile that no longer exists is dropped, so a window
   * that still holds a deleted profile's rows cannot write them back.
   */
  async updateExpandedTreeItems(items: string[]): Promise<void> {
    await this.ensureExists();
    this.db.transaction((tx) => {
      const live = new Set(
        tx
          .select({ id: schema.connections.id })
          .from(schema.connections)
          .all()
          .map((row) => row.id)
      );
      const kept = items.filter((id) => {
        const profile = profileOfTreeId(id);
        return profile === undefined || live.has(profile);
      });
      tx.update(schema.uiState)
        .set({ expandedTreeItems: kept, updatedAt: new Date() })
        .where(eq(schema.uiState.id, 1))
        .run();
    });
  }

  async updateCollapsedSections(sections: CollapsedSections): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        collapsedSections: sections,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async updateMainWindowBounds(bounds: WindowBounds): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        mainWindowBounds: bounds,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /**
   * Telemetry is opt-in: a new row stores it off. A row that a build before 3.0.0 made keeps its
   * value, which was on by default.
   */
  async isTelemetryEnabled(): Promise<boolean> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.telemetryEnabled ?? false;
  }

  /**
   * Record this boot and return what the previous one left. `launchNumber` 1 also marks an upgrade.
   */
  async recordLaunch(version: string): Promise<{
    launchNumber: number;
    installedAt: Date;
    previousVersion: string | null;
    isFirstRun: boolean;
    previousSession: {
      startedAt: Date;
      endedAt: Date | null;
      version: string | null;
    } | null;
  }> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });

    const isFirstRun = !row?.installedAt;
    /* Truncated to seconds, the column's precision. */
    const installedAt = row?.installedAt ?? new Date(Math.floor(Date.now() / 1000) * 1000);
    const launchNumber = (row?.launchCount ?? 0) + 1;
    const previousVersion = row?.lastVersion ?? null;

    /* Read before overwriting: a null `endedAt` means that session crashed. */
    const previousSession = row?.sessionStartedAt
      ? {
          startedAt: row.sessionStartedAt,
          endedAt: row.sessionEndedAt ?? null,
          version: row.sessionVersion ?? null
        }
      : null;

    await this.db
      .update(schema.uiState)
      .set({
        installedAt,
        launchCount: launchNumber,
        lastVersion: version,
        // This session's record opens here and closes in `markSessionEnded`, or not at all.
        sessionStartedAt: new Date(Math.floor(Date.now() / 1000) * 1000),
        sessionEndedAt: null,
        sessionVersion: version,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();

    return { launchNumber, installedAt, previousVersion, isFirstRun, previousSession };
  }

  /** Close the record on graceful shutdown; the next boot reports it. */
  async markSessionEnded(): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        sessionEndedAt: new Date(Math.floor(Date.now() / 1000) * 1000),
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async setTelemetryEnabled(enabled: boolean): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ telemetryEnabled: enabled, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async isAutoUpdateEnabled(): Promise<boolean> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.autoUpdateEnabled ?? true;
  }

  async setAutoUpdateEnabled(enabled: boolean): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ autoUpdateEnabled: enabled, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async isTipsEnabled(): Promise<boolean> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.tipsEnabled ?? true;
  }

  async setTipsEnabled(enabled: boolean): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ tipsEnabled: enabled, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async getDismissedTips(): Promise<string[]> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return (row?.dismissedTips as string[]) ?? [];
  }

  async dismissTip(tipId: string): Promise<void> {
    await this.ensureExists();
    const current = await this.getDismissedTips();
    if (!current.includes(tipId)) {
      await this.db
        .update(schema.uiState)
        .set({ dismissedTips: [...current, tipId], updatedAt: new Date() })
        .where(eq(schema.uiState.id, 1))
        .run();
    }
  }

  /**
   * Get or create a stable anonymous device ID
   */
  async getDeviceId(): Promise<string | null> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.deviceId ?? null;
  }

  /**
   * Ensure device ID exists (generates UUID on first call)
   */
  async ensureDeviceId(): Promise<string> {
    const existing = await this.getDeviceId();
    if (existing) return existing;

    const deviceId = crypto.randomUUID();
    await this.db
      .update(schema.uiState)
      .set({ deviceId, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
    return deviceId;
  }

  /** The root key the secrets were written under, or null; one indexed lookup. */
  async getSecretKeyId(): Promise<string | null> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.secretKeyId ?? null;
  }

  async getSecretsMigratedAt(): Promise<Date | null> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return migratedAtOf(row?.secretsMigratedAt ?? null);
  }

  async getDefaultResultView(): Promise<string | null> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.defaultResultView ?? null;
  }

  async setDefaultResultView(view: string | null): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ defaultResultView: view, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async isAutoSchemaAnalysis(): Promise<boolean> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.autoSchemaAnalysis ?? true;
  }

  async setAutoSchemaAnalysis(enabled: boolean): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ autoSchemaAnalysis: enabled, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async getSchemaSampleSize(): Promise<number> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.schemaSampleSize ?? 50;
  }

  async setSchemaSampleSize(size: number): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ schemaSampleSize: size, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async getDateDisplayFormat(): Promise<string> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return row?.dateDisplayFormat ?? 'iso';
  }

  async setDateDisplayFormat(format: string): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ dateDisplayFormat: format, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  async getKeybindingOverrides(): Promise<KeybindingOverrides> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return (row?.keybindingOverrides as KeybindingOverrides) ?? {};
  }

  /** Apply `change` to the stored overrides in one transaction, and answer the new map. */
  async updateKeybindingOverrides(change: KeybindingOverridesChange): Promise<KeybindingOverrides> {
    await this.ensureExists();
    return this.db.transaction((tx) => {
      const row = tx
        .select({ keybindingOverrides: schema.uiState.keybindingOverrides })
        .from(schema.uiState)
        .where(eq(schema.uiState.id, 1))
        .get();
      const next: KeybindingOverrides = {
        ...((row?.keybindingOverrides as KeybindingOverrides | null) ?? {})
      };
      for (const id of change.remove) delete next[id];
      Object.assign(next, change.set);
      tx.update(schema.uiState)
        .set({ keybindingOverrides: next, updatedAt: new Date() })
        .where(eq(schema.uiState.id, 1))
        .run();
      return next;
    });
  }

  async getFeatureVisibility(): Promise<FeatureVisibility> {
    await this.ensureExists();
    const row = await this.db.query.uiState.findFirst({
      where: eq(schema.uiState.id, 1)
    });
    return (row?.featureVisibility as FeatureVisibility) ?? {};
  }

  async setFeatureVisibility(visibility: FeatureVisibility): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ featureVisibility: visibility, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /** The active theme, or null for the default (the theme routes and the MCP theme tools). */
  async setActiveThemeId(themeId: string | null): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ activeThemeId: themeId, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /** How many operation logs to keep. The operation logs repository applies it. */
  async setLogRetentionLimit(limit: number): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({ logRetentionLimit: limit, updatedAt: new Date() })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /** How much of a query response an operation log keeps. */
  async setLogResponseStorage(config: ResponseStorageConfig): Promise<void> {
    await this.ensureExists();
    await this.db
      .update(schema.uiState)
      .set({
        logResponseMode: config.mode,
        logResponseMaxSizeKb: config.maxSizeKb,
        updatedAt: new Date()
      })
      .where(eq(schema.uiState.id, 1))
      .run();
  }

  /**
   * Ensure UI state row exists (creates default if needed)
   */
  private async ensureExists(): Promise<void> {
    // ON CONFLICT DO NOTHING — concurrent first-time callers (e.g. getAll
    // decrypting many connections in parallel) would otherwise race between
    // the SELECT and the INSERT and trip the UNIQUE constraint on id=1.
    await this.db
      .insert(schema.uiState)
      .values({
        id: 1,
        sidebarWidth: DEFAULT_UI_STATE.sidebarWidth,
        expandedTreeItems: DEFAULT_UI_STATE.expandedTreeItems,
        collapsedSections: DEFAULT_UI_STATE.collapsedSections,
        telemetryEnabled: false,
        updatedAt: new Date()
      })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Stamp the key on the raw handle as the last write of the secrets migration's transaction, before
 * `UIStateModel` exists. Stamping early would strand unreadable rows.
 */
export function stampSecretKeyIn(sqlite: Database, fingerprint: string, at: Date): void {
  sqlite
    .query('UPDATE ui_state SET secret_key_id = ?, secrets_migrated_at = ? WHERE id = 1')
    .run(fingerprint, Math.floor(at.getTime() / 1000));
}

/**
 * Older sweeps wrote milliseconds into the seconds column; a value of 1e11 or more is milliseconds.
 */
function migratedAtOf(read: Date | null): Date | null {
  if (read === null) return null;
  const stored = read.getTime() / 1000;
  return stored >= 1e11 ? new Date(stored) : read;
}
