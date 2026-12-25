/**
 * Turns Playwright's VP8 `.webm` capture into delivery files. The recording is kept as
 * `master.webm`; from it come `<id>.mp4` (H.264, `+faststart`), `<id>.webm` (VP9), a poster and
 * `chapters.json`. Output is constant 30 fps, at the master's own size, never cropped or padded,
 * and the boot before the app was ready is cut.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { CaptionMap } from './captions';
import { BAND_COLOR, BAND_HEIGHT, buildAss, buildCues } from './captions';
import type { BeatMark } from './human';

export type EncodeOptions = {
  /** The recording. Moved to `<outDir>/master.webm`, or `master.mp4` for a screencast. */
  recorded: string;
  outDir: string;
  id: string;
  beats: BeatMark[];
  /** Milliseconds of boot the master opens with. All but `LEAD_IN_MS` is cut. */
  preRollMs?: number;
  /** Second to take the poster from, measured on the DELIVERED video. */
  posterAtSec?: number;
  /**
   * Beat label to caption. Without it no captioned cut is made; the clean files exist either way.
   */
  captions?: CaptionMap;
  /**
   * A take that a film cuts: a finer mp4 with a keyframe each half second, for seeks, and no VP9
   * copy, which is slow at twice the size.
   */
  forFilm?: boolean;
  log: (message: string) => void;
};

export type EncodeResult = {
  master: string;
  mp4: string;
  /** Absent for a film's take. */
  webm?: string;
  poster: string;
  chapters: string;
  durationSec: number;
  width: number;
  height: number;
  /** The captioned cut, when the scene carries captions. */
  captioned?: { mp4: string; webm: string; ass: string; width: number; height: number };
};

const FPS = 30;

/** Boot kept before the first step, so the video opens on a still workspace, not mid-gesture. */
const LEAD_IN_MS = 700;

export function assertFfmpeg(): void {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
  } catch {
    throw new Error(
      'ffmpeg and ffprobe are not on PATH, and the recordings cannot be delivered without them.\n' +
        '  Windows: winget install Gyan.FFmpeg\n' +
        '  macOS:   brew install ffmpeg\n' +
        '  Linux:   apt install ffmpeg\n' +
        'The raw recording is kept either way — re-run with --no-encode to skip this step.'
    );
  }
}

function ffmpeg(args: string[], cwd?: string): void {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: 'inherit', cwd });
}

function durationOf(file: string): number {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  );
  return Number.parseFloat(out.trim()) || 0;
}

/** The master's size rounded down to even: `yuv420p` needs even dimensions. */
function sizeOf(file: string): { width: number; height: number } {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      file
    ],
    { encoding: 'utf8' }
  );
  const [width, height] = out.trim().split(',').map(Number);
  if (!width || !height) throw new Error(`ffprobe could not read the size of ${file}`);
  return { width: width - (width % 2), height: height - (height % 2) };
}

export function encode(options: EncodeOptions): EncodeResult {
  const { recorded, outDir, id, beats, log } = options;
  mkdirSync(outDir, { recursive: true });

  // The recorder names its file after a page id. A previous take of the scene is replaced.
  const master = join(outDir, `master${extname(recorded)}`);
  if (master !== recorded) renameSync(recorded, master);

  // `-ss` before `-i` seeks the input and restarts the output timestamps at zero.
  const trimSec = Math.max(0, ((options.preRollMs ?? 0) - LEAD_IN_MS) / 1000);
  const trim = trimSec > 0 ? ['-ss', trimSec.toFixed(3)] : [];
  const durationSec = Math.max(0, durationOf(master) - trimSec);
  // `scale` only trims an odd dimension to even; on an even master it does nothing.
  const { width, height } = sizeOf(master);
  const scale = `scale=${width}:${height}:flags=lanczos`;

  const mp4 = join(outDir, `${id}.mp4`);
  log(`  encode: ${id}.mp4`);
  ffmpeg([
    ...trim,
    '-i',
    master,
    '-vf',
    scale,
    '-fps_mode',
    'cfr',
    '-r',
    String(FPS),
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-preset',
    'slow',
    '-crf',
    options.forFilm ? '14' : '20',
    ...(options.forFilm ? ['-g', String(FPS / 2)] : []),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    mp4
  ]);

  const webm = join(outDir, `${id}.webm`);
  if (!options.forFilm) {
    log(`  encode: ${id}.webm`);
    ffmpeg([
      ...trim,
      '-i',
      master,
      '-vf',
      scale,
      '-fps_mode',
      'cfr',
      '-r',
      String(FPS),
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '32',
      '-b:v',
      '0',
      '-row-mt',
      '1',
      '-an',
      webm
    ]);
  }

  // A poster from a third in, since frame 0 is an empty workspace. Clamped with a warning: past
  // the end ffmpeg exits 244 silently.
  const requestedPosterAt = options.posterAtSec ?? Math.max(0.5, durationSec / 3);
  const latestPosterAt = Math.max(0.5, durationSec - 2);
  const posterAt = Math.min(requestedPosterAt, latestPosterAt);
  const poster = join(outDir, `${id}-poster.webp`);
  if (posterAt !== requestedPosterAt) {
    log(
      `  WARN posterAtSec ${requestedPosterAt}s is past this take (${durationSec.toFixed(1)}s) — ` +
        `using ${posterAt.toFixed(1)}s. Re-measure it and update the scene.`
    );
  }
  log(`  encode: ${id}-poster.webp at ${posterAt.toFixed(1)}s`);
  ffmpeg([
    '-ss',
    String(trimSec + posterAt),
    '-i',
    master,
    '-frames:v',
    '1',
    '-vf',
    scale,
    '-quality',
    '88',
    poster
  ]);

  // One clock for chapters and captions, so they cannot drift apart.
  const deliveredBeats = beats.map((beat) => ({
    label: beat.label,
    atSec: Number(((beat.atMs + LEAD_IN_MS) / 1000).toFixed(2))
  }));

  const captioned = encodeCaptioned({
    outDir,
    id,
    master,
    trim,
    width,
    height,
    durationSec,
    beats: deliveredBeats,
    captions: options.captions,
    log
  });
  const captionedGeometry = captioned
    ? { width: captioned.captioned.width, height: captioned.captioned.height }
    : null;

  const chapters = join(outDir, 'chapters.json');
  writeFileSync(
    chapters,
    `${JSON.stringify(
      {
        id,
        durationSec: Number(durationSec.toFixed(2)),
        // The delivered size, which the site stamps into its manifest for the aspect ratio.
        width,
        height,
        // Only with captions: that cut is taller.
        ...(captionedGeometry ? { captioned: captionedGeometry } : {}),
        recordedAt: new Date().toISOString(),
        // Against the delivered file, not the master.
        beats: deliveredBeats
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  return {
    master,
    mp4,
    ...(options.forFilm ? {} : { webm }),
    poster,
    chapters,
    durationSec,
    width,
    height,
    ...(captioned ?? {})
  };
}

/** The take with a caption band below, encoded from the master to save a generation of loss. */
function encodeCaptioned(options: {
  outDir: string;
  id: string;
  master: string;
  trim: string[];
  width: number;
  height: number;
  durationSec: number;
  beats: { label: string; atSec: number }[];
  captions: CaptionMap | undefined;
  log: (message: string) => void;
}): { captioned: NonNullable<EncodeResult['captioned']> } | undefined {
  const { outDir, id, master, trim, width, height, durationSec, beats, captions, log } = options;
  if (!captions || Object.keys(captions).length === 0) return undefined;

  const cues = buildCues(beats, captions, durationSec);
  if (cues.length === 0) {
    log('  WARN the scene carries captions but no beat matched one — no captioned cut');
    return undefined;
  }

  // Even, for `yuv420p`, the same rule the master's own geometry follows.
  const paddedHeight = height + BAND_HEIGHT + ((height + BAND_HEIGHT) % 2);
  const ass = join(outDir, `${id}.ass`);
  writeFileSync(ass, buildAss(cues, width, paddedHeight), 'utf8');

  // `pad` leaves a band below the picture, then `subtitles` draws into the padded frame. The
  // filename is bare and ffmpeg runs in `outDir`: the filter would read a Windows drive colon as
  // its own option separator.
  const filters = `pad=${width}:${paddedHeight}:0:0:color=${BAND_COLOR},subtitles=${id}.ass`;
  // So every other path must be absolute.
  const masterPath = resolve(master);
  const mp4 = join(outDir, `${id}-captioned.mp4`);
  log(`  encode: ${id}-captioned.mp4 (${cues.length} captions)`);
  ffmpeg(
    [
      ...trim,
      '-i',
      masterPath,
      '-vf',
      filters,
      '-fps_mode',
      'cfr',
      '-r',
      String(FPS),
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-preset',
      'slow',
      // Better than the clean cut's 20: a higher CRF smears flat colour and small text first.
      '-crf',
      '18',
      // About two seconds between keyframes, so the player can seek this one by chapter.
      '-g',
      String(FPS * 2),
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      resolve(mp4)
    ],
    outDir
  );

  const webm = join(outDir, `${id}-captioned.webm`);
  log(`  encode: ${id}-captioned.webm`);
  ffmpeg(
    [
      ...trim,
      '-i',
      masterPath,
      '-vf',
      filters,
      '-fps_mode',
      'cfr',
      '-r',
      String(FPS),
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '30',
      '-b:v',
      '0',
      '-row-mt',
      '1',
      '-an',
      resolve(webm)
    ],
    outDir
  );

  return { captioned: { mp4, webm, ass, width, height: paddedHeight } };
}
