import { nanoid } from 'nanoid';
import { logger } from '../../platform/logger';
import type { MCPRunAccess } from '../../providers/run/runAuthorization';
import type { MCPSettingsData, MCPSettingsRepository } from './mcpSettingsRepository';
import { toolBlockOf } from './toolBlocks';

export type MCPSettings = MCPSettingsData;

export class MCPSettingsManager {
  private cache: MCPSettings | null = null;
  private repository: MCPSettingsRepository;

  constructor(repository: MCPSettingsRepository) {
    this.repository = repository;
  }

  async init(): Promise<void> {
    const settings = await this.repository.get();
    if (settings.unreadable) {
      // Each damaged column already reads as its strictest value. AI Access says so.
      logger.warn(
        { columns: settings.unreadable },
        'Some AI Access settings cannot be read; they act at their strictest until saved again'
      );
    }
    if (settings.tokenUnreadable) {
      // A stored token this launch cannot read. Minting a replacement would silently invalidate
      // every AI client config the user has, so the launch goes without instead — and says so.
      logger.warn(
        'The MCP token cannot be read with the current secrets key; MCP is unavailable this launch'
      );
      this.cache = settings;
    } else if (!settings.token) {
      // First run — generate a token
      this.cache = await this.repository.save({ token: nanoid(32) });
    } else {
      this.cache = settings;
    }
  }

  get(): MCPSettings {
    if (!this.cache) {
      throw new Error('MCPSettingsManager not initialized — call init() first');
    }
    return this.cache;
  }

  /** What an assistant's run and a review's claim are checked against now (`runAuthorization.ts`). */
  runAccess(): MCPRunAccess {
    const settings = this.get();
    return {
      enabled: settings.enabled,
      scope: settings.scope,
      isBlocked: (tool) => toolBlockOf(settings, tool) !== null
    };
  }

  async save(settings: Partial<MCPSettings>): Promise<MCPSettings> {
    const merged = await this.repository.save(settings);
    this.cache = merged;
    logger.info(
      {
        enabled: merged.enabled,
        // The POLICY, not `reviewModeEnabled` — that column is kept in lockstep with the
        // database row for pre-1.9.2 installs and decides nothing on its own, so a log line
        // reading it would answer the wrong question about why a call was or was not gated.
        workspace: merged.toolPolicy.workspace,
        appDelete: merged.toolPolicy.appDelete,
        database: merged.toolPolicy.database,
        port: merged.port,
        scope: merged.scope.mode,
        scopedConnections: merged.scope.connections.length,
        skipQueryTabs: merged.skipQueryTabs
      },
      'MCP settings updated'
    );
    return merged;
  }

  /**
   * Rotate the token, or refuse.
   *
   * In a read-only key state the repository stores nothing. Returning the freshly minted `nanoid`
   * anyway would show the user a token that is on disk nowhere, cannot authenticate against the
   * cache the transport compares with, and — the part that matters for a rotation — has NOT
   * replaced the old one, which still works. A rotate-to-revoke that revokes nothing while
   * reporting success is worse than a refusal.
   *
   * `save` reports what it actually persisted, so an empty answer means the write was suppressed.
   */
  async regenerateToken(): Promise<string> {
    const saved = await this.save({ token: nanoid(32) });
    if (!saved.token) {
      throw new Error(
        'The AI access token cannot be rotated while the stored secrets are unreadable. Restart with your system keychain available and try again.'
      );
    }
    return saved.token;
  }
}
