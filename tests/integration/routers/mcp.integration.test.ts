import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

describe('mcp router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('mcp');
  });

  afterEach(() => app.cleanup());

  describe('getSettings', () => {
    it('returns default settings with generated token', async () => {
      const settings = await app.caller.mcp.getSettings();
      expect(settings.enabled).toBe(false);
      // ON by default: a fresh install puts a human between a model's query and the database until
      // the user decides otherwise. `mcpSettingsRepository.unit.test.ts` owns the fresh-vs-stored
      // distinction; this is the router agreeing with it.
      expect(settings.reviewModeEnabled).toBe(true);
      expect(settings.port).toBeNull();
      expect(settings.token).toBeDefined();
      expect(settings.token.length).toBe(32);
      expect(settings.url).toBe('');
    });
  });

  describe('the server state', () => {
    it('reports a server that could not start as failed, with its reason and no URL', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      const reason = 'Port 27320 is in use or blocked, and no other port could be opened.';
      app.mcpServer.state = { state: 'failed', reason };

      const settings = await app.caller.mcp.getSettings();

      expect(settings.enabled).toBe(true);
      expect(settings.server).toEqual({ state: 'failed', reason });
      expect(settings.activePort).toBeNull();
      expect(settings.url).toBe('');
    });

    it('says starting while on with no port, and off while off', async () => {
      expect((await app.caller.mcp.getSettings()).server).toEqual({ state: 'off' });
      await app.caller.mcp.updateSettings({ enabled: true });
      expect((await app.caller.mcp.getSettings()).server).toEqual({ state: 'starting' });
    });

    it('restarts the server on Retry, and changes no setting', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      app.onMCPSettingsChange.mockClear();
      app.mcpServer.state = { state: 'running', port: 27320 };

      const retried = await app.caller.mcp.restartServer();

      expect(app.onMCPSettingsChange).toHaveBeenCalledTimes(1);
      expect(retried.enabled).toBe(true);
      expect(retried.server).toEqual({ state: 'running', port: 27320 });
    });
  });

  describe('updateSettings', () => {
    it('enables MCP', async () => {
      const result = await app.caller.mcp.updateSettings({ enabled: true });
      expect(result.enabled).toBe(true);
      expect(app.onMCPSettingsChange).toHaveBeenCalled();
    });

    it('asks before a database tool, and keeps the review column in step', async () => {
      const result = await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
      });
      expect(result.toolPolicy.database).toBe('ask');
      expect(result.reviewModeEnabled).toBe(true);
    });

    it('takes no review mode switch: the v1 field changes nothing', async () => {
      const before = await app.caller.mcp.getSettings();
      await app.caller.mcp.updateSettings({ reviewModeEnabled: false } as never);
      const after = await app.caller.mcp.getSettings();
      expect(after.toolPolicy).toEqual(before.toolPolicy);
      expect(after.reviewModeEnabled).toBe(before.reviewModeEnabled);
    });

    it('applies multiple updates at once', async () => {
      const result = await app.caller.mcp.updateSettings({
        enabled: true,
        toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
      });
      expect(result.enabled).toBe(true);
      expect(result.toolPolicy.database).toBe('ask');
    });

    it('preserves unchanged settings', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      const result = await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
      });
      expect(result.enabled).toBe(true);
      expect(result.toolPolicy.database).toBe('ask');
    });

    /**
     * `onSettingsChange` restarts the MCP HTTP server, so it fires for the two inputs the listener
     * is built from (`enabled` and `port`) and deliberately NOT for the others: review mode and
     * scope are read per tool call off the shared settings manager (`mcp.ts`), so restarting for
     * them would drop every connected client's session for no reason.
     */
    it('restarts the server for enabled, but not for a review-mode-only change', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      expect(app.onMCPSettingsChange).toHaveBeenCalledTimes(1);

      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
      });
      expect(app.onMCPSettingsChange).toHaveBeenCalledTimes(1);
    });

    it('restarts the server when the port changes', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      expect(app.onMCPSettingsChange).toHaveBeenCalledTimes(1);

      await app.caller.mcp.updateSettings({ port: 41234 });
      expect(app.onMCPSettingsChange).toHaveBeenCalledTimes(2);
    });
  });

  describe('regenerateToken', () => {
    it('generates a new token', async () => {
      const before = await app.caller.mcp.getSettings();
      const result = await app.caller.mcp.regenerateToken();
      expect(result.token).toBeDefined();
      expect(result.token.length).toBe(32);
      expect(result.token).not.toBe(before.token);
    });

    it('preserves other settings', async () => {
      await app.caller.mcp.updateSettings({ enabled: true });
      const result = await app.caller.mcp.regenerateToken();
      expect(result.enabled).toBe(true);
    });
  });

  describe('activity', () => {
    it('returns an empty trail initially', async () => {
      expect(await app.caller.mcp.getActivity()).toEqual([]);
      expect(await app.caller.mcp.activityCount()).toBe(0);
    });

    it('clears without error when empty', async () => {
      expect(await app.caller.mcp.clearActivity()).toEqual({ success: true });
      expect(await app.caller.mcp.getActivity()).toEqual([]);
    });

    it('answers NOT_FOUND for an id it does not hold', async () => {
      const error = await rejection(app.caller.mcp.getActivityById('nope'));
      expect(error.message).toContain('not found');
    });
  });

  describe('approvals', () => {
    it('has nothing pending on a fresh app', async () => {
      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
    });

    /** A stale card's click is an ordinary outcome, not an error to toast. */
    it('answers applied:false for an approval it does not hold, rather than throwing', async () => {
      expect(
        await app.caller.mcp.resolveApproval({ approvalId: 'gone', decision: 'approved' })
      ).toEqual({ applied: false, status: 'expired' });
    });
  });
});
