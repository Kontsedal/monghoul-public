import { describe, expect, it, mock } from 'bun:test';
import { toolPolicyFromReviewMode } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import type {
  MCPSettingsData,
  MCPSettingsRepository
} from '@sidecar/mcp/access/mcpSettingsRepository';

const DEFAULT_SETTINGS: MCPSettingsData = {
  enabled: false,
  token: '',
  reviewModeEnabled: false,
  port: 27320,
  scope: defaultMCPScope(),
  // Derived rather than defaulted: the repository keeps these two in lockstep, so a fixture
  // pairing review mode OFF with a policy that gates destructive tools is a state the manager
  // under test can never be handed.
  toolPolicy: toolPolicyFromReviewMode(false),
  blockedCategories: [],
  blockedTools: [],
  toolsToReview: [],
  activityArgsMode: 'summary',
  skipQueryTabs: false
};

function createMockRepository(overrides: Partial<MCPSettingsData> = {}): MCPSettingsRepository {
  const stored: MCPSettingsData = { ...DEFAULT_SETTINGS, ...overrides };

  return {
    get: mock(async () => ({ ...stored })),
    save: mock(async (partial: Partial<MCPSettingsData>) => {
      Object.assign(stored, partial);
      return { ...stored };
    })
  } as unknown as MCPSettingsRepository;
}

describe('MCPSettingsManager', () => {
  describe('init', () => {
    it('generates a token on first run when token is empty', async () => {
      const repo = createMockRepository({ token: '' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      expect(repo.save).toHaveBeenCalledTimes(1);
      const saveArg = (repo.save as any).mock.calls[0][0];
      expect(saveArg.token).toBeDefined();
      expect(saveArg.token.length).toBeGreaterThan(0);
    });

    it('does not generate a token when one already exists', async () => {
      const repo = createMockRepository({ token: 'existing-token' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      expect(repo.save).not.toHaveBeenCalled();
    });

    it('caches settings after init', async () => {
      const repo = createMockRepository({ token: 'tok', enabled: true });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const settings = manager.get();
      expect(settings.token).toBe('tok');
      expect(settings.enabled).toBe(true);
    });
  });

  describe('get', () => {
    it('throws when not initialized', () => {
      const repo = createMockRepository();
      const manager = new MCPSettingsManager(repo);
      expect(() => manager.get()).toThrow('not initialized');
    });

    it('returns cached settings after init', async () => {
      const repo = createMockRepository({ token: 'abc', port: 9999 });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const settings = manager.get();
      expect(settings.port).toBe(9999);
      expect(repo.get).toHaveBeenCalledTimes(1);
    });
  });

  describe('save', () => {
    it('updates settings and refreshes cache', async () => {
      const repo = createMockRepository({ token: 'tok' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const result = await manager.save({ enabled: true, port: 5000 });
      expect(result.enabled).toBe(true);
      expect(result.port).toBe(5000);

      const cached = manager.get();
      expect(cached.enabled).toBe(true);
      expect(cached.port).toBe(5000);
    });

    it('delegates to repository save', async () => {
      const repo = createMockRepository({ token: 'tok' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      await manager.save({ enabled: true });
      expect(repo.save).toHaveBeenCalledWith({ enabled: true });
    });
  });

  describe('regenerateToken', () => {
    it('returns a new token string', async () => {
      const repo = createMockRepository({ token: 'old-token' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const newToken = await manager.regenerateToken();
      expect(newToken).toBeDefined();
      expect(newToken.length).toBeGreaterThan(0);
      expect(newToken).not.toBe('old-token');
    });

    it('saves the new token via save()', async () => {
      const repo = createMockRepository({ token: 'old-token' });
      const manager = new MCPSettingsManager(repo);
      await manager.init();

      const newToken = await manager.regenerateToken();

      const saveCalls = (repo.save as any).mock.calls;
      const lastCall = saveCalls[saveCalls.length - 1][0];
      expect(lastCall.token).toBe(newToken);
    });
  });
});
