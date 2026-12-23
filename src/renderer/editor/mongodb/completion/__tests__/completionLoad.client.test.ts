import { expect, it, vi } from 'vitest';
import { monacoStub } from './completionHarness';

/**
 * The completion modules load without the real `monaco-editor` when a test mocks
 * `editor/monacoSetup`. The completion files do that mock and load the modules in a `beforeAll`, so
 * the hook timeout bounds the load. A module that imports `monaco-editor` itself takes about 5.2
 * seconds, and a full client run can push some of the six completion files past the 10-second
 * hook timeout. Through `monacoSetup` the load takes about 0.23 seconds.
 */

const seen = vi.hoisted(() => ({ monaco: false }));

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));
vi.mock('monaco-editor', async (original) => {
  seen.monaco = true;
  return original();
});
// The deep entry points load the same Monaco under another module ID.
vi.mock('monaco-editor/editor/editor.api', async (original) => {
  seen.monaco = true;
  return original();
});
vi.mock('monaco-editor/editor/editor.main', async (original) => {
  seen.monaco = true;
  return original();
});

it('the completion modules load without the real monaco-editor', async () => {
  await import('@renderer/editor/mongodb/completion/queryCompletions');
  await import('@renderer/editor/mongodb/completion/stageCompletions');
  expect(seen.monaco).toBe(false);
}, 60_000);
