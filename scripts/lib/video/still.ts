/**
 * What a still is, as a value.
 *
 * ## Why this sits in a directory called `video`
 *
 * Because everything it needs is already here: `stage.ts` boots the five processes, `arrange.ts`
 * carries the tRPC client and the demo allow-list, and `scene.ts` owns the selector helpers. A
 * still is the same world with the recorder off. Renaming the directory would touch twenty files
 * and two wiki pages to make one path read better, so the name stays.
 *
 * ## The two halves, and why they are not a scene's two halves
 *
 * `arrange` is identical to a scene's: it runs over tRPC before the browser exists, and it puts
 * the world in the state the picture is of. `pose` is where a still differs. A scene ACTS through
 * `Human` (bezier pointer paths, per-keystroke jitter, reads and beats), because a video has to
 * read as a person operating the app. A still has no time in it. Nobody watches the pointer travel
 * to the button, so `pose` gets the raw page and clicks it.
 *
 * ## Why a file rather than a row in a table
 *
 * `src/lib/shots.ts` on the site is a table because a Storybook shot names a story and a size and
 * nothing else. A still here has to reach a state: connect, sync, select two rows, open a modal.
 * That is code, and `scene.ts` records the same reasoning for scenes.
 */
import type { Page } from 'playwright';
import type { AnyScene, ArrangeContext, StageServer } from './scene';
import { defineScene } from './scene';

export type PoseContext<State> = {
  /** The page, driven with plain Playwright. No `Human`: see the note above. */
  page: Page;
  /** What `arrange` returned. */
  state: State;
};

export type SceneStill<State = unknown> = {
  /** Output basename: `out/scene-shots/<id>.png`. Kebab-case. */
  id: string;
  /** One line, shown by `--list`. What the picture shows. */
  description: string;
  server: StageServer;
  /** Built-in theme id. Defaults to `monghoul-dark`. */
  theme?: string;
  /** Chromium's colour scheme, kept in step with `theme` so nothing renders a light flash. */
  colorScheme?: 'dark' | 'light';
  /**
   * The window, in pixels. Defaults to 1280x800.
   *
   * The same rule the video harness learned applies here, and `stage.ts` has the full account: the
   * window is the picture, nothing downstream rescales it, and CSS `zoom` breaks every component
   * that measures itself. A panel that does not fit means the window was the wrong size.
   */
  viewport?: { width: number; height: number };
  /** Extra wait after the app is up, before posing. */
  settleMs?: number;
  /**
   * Crop to a panel's border box, with `pad` pixels of margin around it.
   *
   * A selector rather than a rectangle, for the reason `monghoul.com > .wiki/decisions/
   * crop-to-a-panel-not-a-rectangle.md` records: a hand-measured rectangle is a guess about where
   * a panel sits, and it stops being true the moment the layout moves. Nine site images shipped
   * cut through a control that way.
   */
  clip?: { selector: string; pad?: number };
  /**
   * Leave the pointer where `pose` left it, instead of parking it off the window.
   *
   * Set this only when the hover state IS the subject. `scene-shot.ts` explains the default: the
   * app reacts to hover, so a pointer resting where the last click put it holds a popover open
   * over the picture.
   */
  keepPointer?: boolean;
  /** Put the world in the state the picture is of. Runs before the browser exists. */
  arrange(context: ArrangeContext): Promise<State>;
  /** Drive the app to the state worth photographing. Optional: many stills are the app at rest. */
  pose?(context: PoseContext<State>): Promise<void>;
};

/** A still whose state type has been forgotten, which is all the runner needs. */
export type AnySceneStill = SceneStill<never>;

export function defineStill<State>(still: SceneStill<State>): SceneStill<State> {
  return still;
}

/**
 * A still, as the thing `openStage` already knows how to stand up.
 *
 * `openStage` reads a scene for its world and never calls `act`, so the adapter supplies an empty
 * one rather than the harness growing a second entry point. `scene-shot.ts` drives `pose` itself,
 * after the stage is open and before the shutter.
 */
export function stillAsScene(still: AnySceneStill): AnyScene {
  return defineScene({
    id: still.id,
    description: still.description,
    server: still.server,
    theme: still.theme,
    colorScheme: still.colorScheme,
    viewport: still.viewport,
    settleMs: still.settleMs,
    arrange: still.arrange,
    // Unreachable. A still is posed with the raw page, so this half of a Scene has no work here.
    act: async () => {}
  }) as AnyScene;
}
