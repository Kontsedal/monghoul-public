/**
 * The command port.
 *
 * Every controller that saves a tab's text, waits for it to be saved or runs a tab's query
 * reaches the window's command owner through `ctx.deps.commands`. Each root builds its own port with its deps
 * (`root.ts` `buildDeps`), and the root controller installs the accessor of its
 * `providerCommands` child before it builds its tab collection. So the port is per document,
 * holds no module state, and the first call attaches the child; a view never constructs it.
 *
 * Tests build a port over their fakes (`tests/helpers/client/fakeCommands.ts`).
 */
import type { PendingEdits } from './pendingEdits';
import type { RedisConsoleLane } from './redis/redisConsoleLane';
import type { RunSubmissions } from './runSubmissions';
import type { SaveLanes } from './saveLanes';

/** What the command owner hands the port. */
export interface CommandOwner {
  lanes: SaveLanes;
  runs: RunSubmissions;
  /** The tabs' pending grid edits. */
  pendingEdits: PendingEdits;
  /** The Redis consoles' save lane. */
  consoleLane: RedisConsoleLane;
}

export interface CommandPort {
  /** The window's save lanes. Throws when no root installed its command owner yet. */
  saveLanes(): SaveLanes;
  /** The window's Run action. Throws like `saveLanes`. */
  runs(): RunSubmissions;
  /** The window's pending grid edits. Throws like `saveLanes`. */
  pendingEdits(): PendingEdits;
  /** The window's Redis console save lane. Throws like `saveLanes`. */
  consoleLane(): RedisConsoleLane;
  /** Called once by the root controller; a second call throws. */
  install(accessor: () => CommandOwner): void;
}

export function createCommandPort(): CommandPort {
  let accessor: (() => CommandOwner) | null = null;
  const owner = (): CommandOwner => {
    if (!accessor) throw new Error('The window has no command owner yet');
    return accessor();
  };
  return {
    saveLanes: () => owner().lanes,
    runs: () => owner().runs,
    pendingEdits: () => owner().pendingEdits,
    consoleLane: () => owner().consoleLane,
    install(next) {
      if (accessor) throw new Error('The window already has a command owner');
      accessor = next;
    }
  };
}
