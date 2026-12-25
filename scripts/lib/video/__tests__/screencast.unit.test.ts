import { describe, expect, it } from 'bun:test';
import { concatList, scaleArgs } from '../screencast';

const durations = (list: string): number[] =>
  [...list.matchAll(/^duration (\S+)$/gm)].map((match) => Number(match[1]));

describe('concatList', () => {
  it('holds each frame until the next one, and the last until the end', () => {
    const list = concatList(
      [
        { file: 'a.jpg', atSec: 10 },
        { file: 'b.jpg', atSec: 10.016 },
        { file: 'c.jpg', atSec: 10.5 }
      ],
      12
    );
    expect(durations(list)).toEqual([0.016, 0.484, 1.5]);
    // The demuxer drops the last duration unless the file is named again.
    expect(list.endsWith('file c.jpg\noption framerate 1000\n')).toBe(true);
  });

  it('gives each still a fine clock, so 60 fps frames are not rounded to 40 ms', () => {
    const list = concatList(
      [
        { file: 'a.jpg', atSec: 0 },
        { file: 'b.jpg', atSec: 1 / 60 }
      ],
      1
    );
    expect(list).toContain('file a.jpg\noption framerate 1000\nduration 0.016667');
    expect(list).toContain('file b.jpg\noption framerate 1000\n');
  });

  it('never writes a zero or negative duration for frames out of order', () => {
    const list = concatList(
      [
        { file: 'a.jpg', atSec: 5 },
        { file: 'b.jpg', atSec: 5 },
        { file: 'c.jpg', atSec: 4.9 }
      ],
      4
    );
    expect(durations(list).every((duration) => duration > 0)).toBe(true);
  });

  it('is only a header with no frames', () => {
    expect(concatList([], 1)).toBe('ffconcat version 1.0\n');
  });
});

describe('scaleArgs', () => {
  it('names the scale and the size in CSS pixels', () => {
    expect(scaleArgs({ width: 1280, height: 720 }, 2)).toEqual([
      '--force-device-scale-factor=2',
      '--window-size=1280,720'
    ]);
  });
});
