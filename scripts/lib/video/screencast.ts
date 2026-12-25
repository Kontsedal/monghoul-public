/**
 * Records a page at two device pixels per CSS pixel, for a film whose camera moves inside the take.
 *
 * Playwright's own recorder always writes one pixel per CSS pixel. Chromium's screencast writes
 * the device's pixels, but only when the scale is a launch flag (`scaleArgs`) and the context
 * sets no viewport of its own: an emulated `deviceScaleFactor` still gives frames of the CSS size
 *. Chromium sends a frame when the picture changes, so each frame keeps its
 * timestamp and `stop` writes them out at a constant rate.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';

/** The launch flags that make a window of this CSS size draw at `scale`. */
export function scaleArgs(size: { width: number; height: number }, scale: number): string[] {
  return [`--force-device-scale-factor=${scale}`, `--window-size=${size.width},${size.height}`];
}

type Frame = { file: string; atSec: number };

/** The ffmpeg concat list of the frames: each one lasts until the next, the last until `endSec`. */
export function concatList(frames: readonly Frame[], endSec: number): string {
  const lines = ['ffconcat version 1.0'];
  for (const [index, frame] of frames.entries()) {
    const until = frames[index + 1]?.atSec ?? endSec;
    // Without a rate of its own a still opens at 25 fps, and every time is rounded to 40 ms.
    lines.push(`file ${frame.file}`, 'option framerate 1000');
    lines.push(`duration ${Math.max(0.001, until - frame.atSec).toFixed(6)}`);
  }
  // The demuxer ignores the last duration unless the file is named again, with the same clock.
  const last = frames.at(-1);
  if (last) lines.push(`file ${last.file}`, 'option framerate 1000');
  return `${lines.join('\n')}\n`;
}

export type Screencast = {
  /** Stop, encode the frames, and return the file. */
  stop(): Promise<string>;
};

export async function startScreencast(
  page: Page,
  options: { dir: string; width: number; height: number; scale: number; fps: number }
): Promise<Screencast> {
  const framesDir = join(options.dir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const session = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  const writes: Promise<void>[] = [];
  let writeError: unknown;

  session.on('Page.screencastFrame', (event) => {
    const file = `${String(frames.length).padStart(6, '0')}.jpg`;
    frames.push({ file, atSec: event.metadata.timestamp ?? Date.now() / 1000 });
    writes.push(
      writeFile(join(framesDir, file), Buffer.from(event.data, 'base64')).catch((error) => {
        writeError ??= error;
      })
    );
    session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
  });
  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 95,
    maxWidth: options.width * options.scale,
    maxHeight: options.height * options.scale
  });

  return {
    stop: async () => {
      const endSec = Date.now() / 1000;
      await session.send('Page.stopScreencast');
      await Promise.all(writes);
      if (writeError) throw writeError;
      if (frames.length === 0) throw new Error('the screencast sent no frames');
      writeFileSync(join(framesDir, 'frames.txt'), concatList(frames, endSec), 'utf8');
      const file = resolve(options.dir, 'screencast.mp4');
      // The demuxer adds the last frame's hold once more after the end, so the length is explicit.
      const seconds = endSec - (frames[0]?.atSec ?? endSec);
      execFileSync(
        'ffmpeg',
        [
          ...['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.txt'],
          // JPEG is full range and BT.601. A player that ignores the tags shows that too pale.
          ...['-vf', `fps=${options.fps},scale=out_range=tv:out_color_matrix=bt709,format=yuv420p`],
          ...['-color_range', 'tv', '-colorspace', 'bt709'],
          ...['-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264'],
          // A master for editing: visually lossless, and a keyframe each half second for seeks.
          ...['-preset', 'veryfast', '-crf', '10', '-g', String(options.fps / 2)],
          ...['-t', seconds.toFixed(3), file]
        ],
        { stdio: 'inherit', cwd: framesDir }
      );
      rmSync(framesDir, { recursive: true, force: true });
      return file;
    }
  };
}
