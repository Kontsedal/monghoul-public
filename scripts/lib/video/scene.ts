/**
 * A video as a value. `arrange` gets a tRPC client and no page; `act` gets a person and no
 * client, so everything the video claims happens on camera. `arrange` returns what `act` needs.
 * Scenes are registered in `scenes/index.ts`.
 */
import type { Page } from 'playwright';
import type { Sidecar } from '../appSidecar';
import type { ArrangeClient } from './arrange';
import type { CaptionMap } from './captions';
import type { Human } from './human';

/**
 * The server a scene needs: `demo` (27099) and `replica` (27022) are MongoDB, and the others are
 * the `bun run demo:up` servers. `sqlite` needs none: `arrange` writes a demo file.
 */
export type StageServer = 'demo' | 'replica' | 'postgresql' | 'clickhouse' | 'redis' | 'sqlite';

export type ArrangeContext = {
  trpc: ArrangeClient;
  /** For the rare scene that needs the port or token. */
  sidecar: Sidecar;
};

export type ActContext<State> = {
  a: Human;
  state: State;
  /** For a wait or check the human layer has no verb for. */
  page: Page;
};

export type Scene<State = unknown> = {
  /** Kebab-case output basename: `out/videos/<id>/<id>.mp4`. */
  id: string;
  /** One line for `--list`: what the video shows. */
  description: string;
  server: StageServer;
  /** The other demo servers the scene uses, checked before `arrange` changes anything. */
  alsoServers?: readonly StageServer[];
  /** Defaults to `monghoul-dark`. */
  theme?: string;
  /** Matches `theme`, so nothing flashes light. */
  colorScheme?: 'dark' | 'light';
  /**
   * The window and the video's size, default 1280×800. Nothing crops downstream, so a subject that
   * needs room asks here. A much wider window renders text too small in the site's column.
   */
  viewport?: { width: number; height: number };
  /**
   * CSS `zoom` on the root. Leave it at 1: components that measure themselves break (`stage.ts`).
   */
  zoom?: number;
  /**
   * Device pixels per CSS pixel in the recording, default 1. At 2 the take is recorded by
   * `screencast.ts` at twice the viewport's size, for a film whose camera moves inside it.
   */
  captureScale?: 1 | 2;
  /**
   * Multipliers on the pointer and typing speed, default 1. Keep 1 where the typing is the subject;
   * below about 0.75 typing reads as a paste.
   */
  pace?: { pointer?: number; typing?: number };
  settleMs?: number;
  posterAtSec?: number;
  /**
   * Captions keyed on `beat()` labels, burned into a `<id>-captioned.*` cut (`captions.ts`). A
   * string shows, `null` clears, and an absent label keeps the current caption.
   */
  captions?: CaptionMap;
  /** Runs before the browser exists. */
  arrange(context: ArrangeContext): Promise<State>;
  /** Real input only, on camera. */
  act(context: ActContext<State>): Promise<void>;
  /** Stops what outlives the page, such as a load generator. */
  cleanup?(state: State): Promise<void>;
};

export type AnyScene = Scene<never>;

export function defineScene<State>(scene: Scene<State>): Scene<State> {
  return scene;
}

export const test = (id: string): string => `[data-testid="${id}"]`;

/**
 * A context-menu item by its `createMenuItem` id, so a reworded label does not break a scene. The
 * test id is on the wrapper; the click target is its `button`.
 */
export const menuItem = (id: string): string => `[data-testid="menu-item-${id}"] button`;

/** Imported, not copied: a stale separator silently matches nothing. */
export { encodeTreeId } from '../../../src/renderer/utils/treeIds';
