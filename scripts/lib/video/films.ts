/**
 * A film: several recorded scenes, delivered as one video.
 *
 * ## Why the showcase is recorded in pieces
 *
 * Nothing in `act()` is transactional. A take writes to MongoDB, opens tabs, moves panels, saves
 * favourites and themes into SQLite — so a step that fails two minutes in cannot be retried from
 * where it stopped, and the whole take is lost. At three minutes that is most of an hour for one
 * wrong selector.
 *
 * Each segment is a scene in its own right: its own `arrange`, its own seed, its own end state,
 * recorded and watched on its own. A failure costs one segment. This joins them.
 *
 * ## Where the cuts are
 *
 * Not wherever the runtime got long. A segment ends where the film changes subject, and the next
 * one arranges the state the previous one finished in — so `showcase-work` opens where
 * `showcase-explore` stopped.
 */
export type Film = {
  /** Output basename: `out/videos/<id>/<id>.mp4`. */
  id: string;
  /** Scene ids, in order. Each must already be recorded into `out/videos/<scene>/`. */
  segments: string[];
  /** One line, for `--list`. */
  description: string;
  /**
   * Second of the FINISHED film the poster is taken from.
   *
   * Measured against the join, not against a segment — a number taken from a segment means
   * nothing once two minutes sit in front of it.
   */
  posterAtSec?: number;
};

export const FILMS: Film[] = [
  {
    id: 'showcase',
    segments: ['showcase-explore', 'showcase-work'],
    description:
      'The hero: what the editor knows, what the result lets you do, and whose app it is',
    /**
     * The hold 2.1s after "run it here" in segment 2: the pipeline, its chart and the live monitor
     * side by side, in Monghoul Dark.
     *
     * Measured against the JOINED film, which is the only clock that means anything here. The last
     * frame of the film is a custom orange-on-charcoal theme, a striking picture and the wrong one
     * for a marketing page: a poster should look like the product, in the dark theme it ships in.
     * Measure this again when a segment before it changes length.
     */
    posterAtSec: 155.4
  }
];
