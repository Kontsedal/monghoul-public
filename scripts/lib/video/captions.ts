/**
 * The caption strip, burned in after the take rather than drawn in the page: wording changes
 * without a re-record, it does not recolour with the app's theme, and a clean master stays. It pads
 * a band below the picture, because every in-frame place is somewhere the film clicks. Captions
 * reuse the beat timestamps of `chapters.json`.
 */
/** Beat label to caption. `null` clears the strip; an absent label holds the previous caption. */
export type CaptionMap = Record<string, string | null>;

export type Cue = { text: string; startSec: number; endSec: number };

/** Under about two seconds a caption is missed; closer beats merge into one cue. */
const MIN_HOLD_SEC = 2;

/** Longest line the band can hold at the size below without wrapping. */
export const MAX_CAPTION_CHARS = 55;

/** Cues against the delivered file. `beats` must already carry the lead-in offset. */
export function buildCues(
  beats: { label: string; atSec: number }[],
  captions: CaptionMap,
  durationSec: number
): Cue[] {
  const cues: Cue[] = [];
  for (const beat of beats) {
    if (!(beat.label in captions)) continue; // absent: the caption on screen stays up
    const text = captions[beat.label];
    // Close whatever is open — a new caption and an explicit clear both end the previous cue.
    const open = cues[cues.length - 1];
    if (open && open.endSec === Number.POSITIVE_INFINITY) open.endSec = beat.atSec;
    if (text === null || text === undefined) continue;
    cues.push({ text, startSec: beat.atSec, endSec: Number.POSITIVE_INFINITY });
  }

  const last = cues[cues.length - 1];
  if (last && last.endSec === Number.POSITIVE_INFINITY) last.endSec = durationSec;

  // Hold the minimum, and drop a cue the next one overruns: two captions in two seconds flicker.
  const held: Cue[] = [];
  for (const cue of cues) {
    if (cue.endSec <= cue.startSec) continue;
    const previous = held[held.length - 1];
    if (previous && cue.startSec < previous.startSec + MIN_HOLD_SEC) {
      previous.endSec = Math.max(previous.endSec, cue.endSec);
      previous.text = cue.text;
      continue;
    }
    held.push({ ...cue, endSec: Math.max(cue.endSec, cue.startSec + MIN_HOLD_SEC) });
  }
  // A held cue may now run past the one after it, or past the file.
  for (let i = 0; i < held.length; i++) {
    const cue = held[i] as Cue;
    const next = held[i + 1];
    if (next) cue.endSec = Math.min(cue.endSec, next.startSec);
    cue.endSec = Math.min(cue.endSec, durationSec);
  }
  return held.filter((cue) => cue.endSec > cue.startSec);
}

/**
 * The band below the picture, in delivered pixels: big enough to breathe, small enough to be
 * furniture.
 */
export const BAND_HEIGHT = 44;

/** What the band is painted, as ffmpeg colour syntax. Near-black, to sit under a dark app. */
export const BAND_COLOR = '0x0E1116';

function assTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

/** Escape ASS markup; `{` opens an override block. */
function assText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

/**
 * An ASS file sized to the padded frame, so a margin here is a pixel there. ASS over one
 * `drawtext` per cue, which would need its own timing and escaping each.
 */
export function buildAss(cues: Cue[], paddedWidth: number, paddedHeight: number): string {
  // Shown at about 0.76x in the site's column, so near 14px on screen.
  const fontSize = 19;
  // Centred in the band: bottom-anchored, then lifted by the slack around the text.
  const marginV = Math.max(0, Math.round((BAND_HEIGHT - fontSize) / 2) - 4);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${paddedWidth}`,
    `PlayResY: ${paddedHeight}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour,' +
      ' Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline,' +
      ' Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // &HAABBGGRR. Alignment 2 is bottom-centre. No outline: the band already contrasts.
    `Style: Caption,Segoe UI,${fontSize},&H00F2F5F7,&H00F2F5F7,&H00000000,&H00000000,` +
      `0,0,0,0,100,100,0,0,1,0,0,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events = cues.map((cue) => {
    // 150 ms in, 180 ms out.
    const body = `{\\fad(150,180)}${assText(cue.text)}`;
    return `Dialogue: 0,${assTime(cue.startSec)},${assTime(cue.endSec)},Caption,,0,0,0,,${body}`;
  });

  return `${[...header, ...events].join('\n')}\n`;
}

/** Captions longer than the band can hold, so a scene reports them before it is recorded. */
export function overlongCaptions(captions: CaptionMap): string[] {
  return Object.values(captions)
    .filter((text): text is string => typeof text === 'string')
    .filter((text) => text.length > MAX_CAPTION_CHARS);
}
