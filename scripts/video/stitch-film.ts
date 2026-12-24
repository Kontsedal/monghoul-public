/**
 * Join recorded segments into one delivered film.
 *
 * ```
 * bun run film --list                 # what can be stitched
 * bun run film showcase               # join the segments already recorded
 * ```
 *
 * ## What this does and does not re-do
 *
 * It does not re-record and it does not re-run a scene. It reads each segment's `master.webm` and
 * its `chapters.json`, and produces one clean film, one captioned film, one poster and one chapter
 * list whose timestamps are against the JOINED file.
 *
 * ## Why it encodes from the masters rather than joining the delivered MP4s
 *
 * Concatenating three finished MP4s and then burning captions over the result compresses the
 * picture twice: once at CRF 20 into the segment, again at CRF 18 into the film. The masters are
 * what the recorder wrote, so joining them with ffmpeg's concat FILTER and encoding once is one
 * generation instead of two — for the price of decoding three files rather than copying them.
 *
 * ## The offsets, and the reason they are not obvious
 *
 * A segment's `chapters.json` carries beats measured against that segment's DELIVERED file, which
 * already has `LEAD_IN_MS` added and its pre-roll trimmed away. So a beat's position in the film is
 * its own `atSec` plus the delivered durations of every segment before it — not its position in the
 * master, and not its position plus a trim. Getting this wrong moves every caption in the film by a
 * fraction of a second, which reads as captions describing the previous shot.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CaptionMap, Cue } from '../lib/video/captions';
import { BAND_COLOR, BAND_HEIGHT, buildAss, buildCues } from '../lib/video/captions';
import { FILMS } from '../lib/video/films';
import { SCENES } from '../lib/video/scenes';

const FPS = 30;
const OUT_ROOT = 'out/videos';

type SegmentChapters = {
  id: string;
  durationSec: number;
  width: number;
  height: number;
  beats: { label: string; atSec: number }[];
};

function ffmpeg(args: string[], cwd?: string): void {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: 'inherit', cwd });
}

/** Where a segment's master and chapter list live, having been recorded already. */
function segmentPaths(sceneId: string): { master: string; chapters: string } {
  const dir = join(OUT_ROOT, sceneId);
  return { master: join(dir, 'master.webm'), chapters: join(dir, 'chapters.json') };
}

/**
 * The pre-roll each segment's delivered file had trimmed off its master.
 *
 * Recovered rather than stored: `chapters.json` records the delivered duration, and the master's
 * own duration is one `ffprobe` away, so the trim is the difference. Storing it would be a second
 * source of truth for a number `encode.ts` already decided.
 */
function trimOf(master: string, deliveredSec: number): number {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', master],
    { encoding: 'utf8' }
  );
  const masterSec = Number.parseFloat(out.trim()) || 0;
  return Math.max(0, masterSec - deliveredSec);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes('--list') || args.length === 0) {
    console.log('\nFilms:\n');
    for (const film of FILMS) {
      console.log(`  ${film.id.padEnd(12)} ${film.description}`);
      console.log(`  ${''.padEnd(12)} ${film.segments.join(' → ')}\n`);
    }
    return;
  }

  const id = args[0] as string;
  const film = FILMS.find((f) => f.id === id);
  if (!film) throw new Error(`no film called "${id}". Known: ${FILMS.map((f) => f.id).join(', ')}`);

  // Read every segment before touching ffmpeg, so a missing recording is reported as the one
  // thing that is wrong rather than as a filter-graph error six arguments in.
  const segments = film.segments.map((sceneId) => {
    const paths = segmentPaths(sceneId);
    if (!existsSync(paths.master) || !existsSync(paths.chapters)) {
      throw new Error(
        `${sceneId} has not been recorded — ${paths.master} is missing.\n` +
          `  bun run video ${sceneId}`
      );
    }
    const chapters = JSON.parse(readFileSync(paths.chapters, 'utf8')) as SegmentChapters;
    const scene = SCENES.find((s) => s.id === sceneId);
    if (!scene) throw new Error(`${sceneId} is not a registered scene`);
    return {
      sceneId,
      master: resolve(paths.master),
      chapters,
      captions: (scene.captions ?? {}) as CaptionMap,
      trimSec: trimOf(paths.master, chapters.durationSec)
    };
  });

  // Every segment has to be the same shape, or the concat filter has to scale one of them — which
  // would mean a scene was recorded at a viewport the film does not use, and that is worth
  // refusing rather than silently resampling.
  const { width, height } = segments[0]!.chapters;
  for (const segment of segments) {
    if (segment.chapters.width !== width || segment.chapters.height !== height) {
      throw new Error(
        `${segment.sceneId} is ${segment.chapters.width}x${segment.chapters.height}, but the film ` +
          `is ${width}x${height}. Every segment needs the same \`viewport\`.`
      );
    }
  }

  const outDir = join(OUT_ROOT, film.id);
  mkdirSync(outDir, { recursive: true });

  // One cue list and one beat list, both offset by the delivered durations already in front.
  const cues: Cue[] = [];
  const beats: { label: string; atSec: number }[] = [];
  let offset = 0;
  for (const segment of segments) {
    const shifted = segment.chapters.beats.map((beat) => ({
      label: beat.label,
      atSec: Number((beat.atSec + offset).toFixed(2))
    }));
    beats.push(...shifted);
    cues.push(...buildCues(shifted, segment.captions, offset + segment.chapters.durationSec));
    offset += segment.chapters.durationSec;
  }
  const durationSec = Number(offset.toFixed(2));

  const inputs = segments.flatMap((segment) => [
    '-ss',
    segment.trimSec.toFixed(3),
    '-i',
    segment.master
  ]);
  const chain = segments.map((_, index) => `[${index}:v]`).join('');
  const concat = `${chain}concat=n=${segments.length}:v=1:a=0[joined]`;

  const mp4 = join(outDir, `${film.id}.mp4`);
  console.log(`  stitch: ${film.id}.mp4 (${segments.length} segments, ${durationSec.toFixed(1)}s)`);
  ffmpeg([
    ...inputs,
    '-filter_complex',
    `${concat};[joined]fps=${FPS}[out]`,
    '-map',
    '[out]',
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-preset',
    'slow',
    '-crf',
    '18',
    '-g',
    String(FPS * 2),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    resolve(mp4)
  ]);

  const webm = join(outDir, `${film.id}.webm`);
  console.log(`  stitch: ${film.id}.webm`);
  ffmpeg([
    ...inputs,
    '-filter_complex',
    `${concat};[joined]fps=${FPS}[out]`,
    '-map',
    '[out]',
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
  ]);

  const paddedHeight = height + BAND_HEIGHT + ((height + BAND_HEIGHT) % 2);
  const ass = join(outDir, `${film.id}.ass`);
  writeFileSync(ass, buildAss(cues, width, paddedHeight), 'utf8');

  // ffmpeg runs in `outDir` so the subtitle filename can stay bare — a Windows absolute path
  // carries a drive colon the `subtitles` filter reads as its own option separator.
  const captionedMp4 = join(outDir, `${film.id}-captioned.mp4`);
  console.log(`  stitch: ${film.id}-captioned.mp4 (${cues.length} captions)`);
  ffmpeg(
    [
      ...inputs,
      '-filter_complex',
      `${concat};[joined]fps=${FPS},pad=${width}:${paddedHeight}:0:0:color=${BAND_COLOR},` +
        `subtitles=${film.id}.ass[out]`,
      '-map',
      '[out]',
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-preset',
      'slow',
      '-crf',
      '18',
      '-g',
      String(FPS * 2),
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      resolve(captionedMp4)
    ],
    outDir
  );

  const requestedPosterAt = film.posterAtSec ?? durationSec / 3;
  const posterAt = Math.min(Math.max(0.5, requestedPosterAt), Math.max(0.5, durationSec - 2));
  const poster = join(outDir, `${film.id}-poster.webp`);
  console.log(`  stitch: ${film.id}-poster.webp at ${posterAt.toFixed(1)}s`);
  ffmpeg([
    '-ss',
    posterAt.toFixed(3),
    '-i',
    resolve(mp4),
    '-frames:v',
    '1',
    '-quality',
    '88',
    poster
  ]);

  writeFileSync(
    join(outDir, 'chapters.json'),
    `${JSON.stringify(
      {
        id: film.id,
        durationSec,
        width,
        height,
        // The captioned cut's own geometry. It is TALLER — the band sits below the picture — and
        // whatever publishes this file sets an element's aspect ratio from these numbers, so a
        // consumer that took the clean height for a captioned file would book a layout shift
        // nobody would think to look for.
        captioned: { width, height: paddedHeight },
        recordedAt: new Date().toISOString(),
        segments: segments.map((segment) => ({
          id: segment.sceneId,
          durationSec: segment.chapters.durationSec
        })),
        beats
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  console.log(`\n   ${durationSec.toFixed(1)}s  ${width}x${height} → ${mp4}`);
  console.log(`   ${width}x${paddedHeight} → ${captionedMp4}`);
}

main();
