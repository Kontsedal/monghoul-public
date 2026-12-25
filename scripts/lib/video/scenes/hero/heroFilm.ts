/**
 * The takes the home film is cut from (the website's `motion/src/hero/`).
 *
 * Each one is an existing scene, unchanged, recorded again in a 16:9 window. The film is 1920x1080
 * and shows the window on a stage, so a 16:9 take needs no reshaping, and the text stays as sharp
 * as the recorder wrote it. The app has no zoom outside the Tauri shell, and CSS `zoom` breaks
 * measured components (`stage.ts`), so a bigger window is the only lever here.
 *
 * The film cuts each take by its beat labels (`chapters.json`), so a scene's `beat()` labels are
 * part of the film's contract: renaming one breaks `motion/src/hero/heroCuts.ts` in the site repo,
 * and its render says which label it could not find.
 *
 * Captions are left out. The film sets its own type over the take.
 */
import type { AnyScene } from '../../scene';
import { encodeTreeId, test } from '../../scene';
import clickhouseExplain from '../clickhouseExplain';
import clusterMonitor from '../clusterMonitor';
import commandPalette from '../commandPalette';
import databaseMap from '../databaseMap';
import explainToIndex from '../explainToIndex';
import generateData from '../generateData';
import postgresqlGridEdit from '../postgresqlGridEdit';
import redisKeyEdit from '../redisKeyEdit';
import showcaseExplore from '../showcase/explore';
import sqliteBrowseEdit from '../sqliteBrowseEdit';
import themesCustom from '../themesCustom';
import writeProtection from '../writeProtection';
import hero from './hero';

const VIEWPORT = { width: 1600, height: 900 };

/**
 * A scene again, under its film id, in a 16:9 window, with no captions. `pace` speeds up
 * the typing or the pointer of a take whose rests were written for a page with captions: the film
 * sets its own type, so the film trims the waits in the take rather than playing it faster.
 */
function forFilm(
  scene: AnyScene,
  id: string,
  viewport = VIEWPORT,
  pace?: AnyScene['pace']
): AnyScene {
  return {
    ...scene,
    id,
    viewport,
    captions: undefined,
    // The camera moves inside the take, so it is recorded at two pixels per CSS pixel.
    captureScale: 2,
    ...(pace ? { pace } : {})
  } as AnyScene;
}

// Typing at 0.8: the query takes about 11 s at the page's pace before the first completion.
export const heroFilmMongodb = forFilm(hero as AnyScene, 'hero-film-mongodb', VIEWPORT, {
  typing: 0.8
});
export const heroFilmPostgresql = forFilm(postgresqlGridEdit as AnyScene, 'hero-film-postgresql');
export const heroFilmRedis = forFilm(redisKeyEdit as AnyScene, 'hero-film-redis');
export const heroFilmClickhouse = forFilm(clickhouseExplain as AnyScene, 'hero-film-clickhouse');
export const heroFilmSqlite = forFilm(sqliteBrowseEdit as AnyScene, 'hero-film-sqlite');
export const heroFilmExplain = forFilm(explainToIndex as AnyScene, 'hero-film-explain');
export const heroFilmProtection = forFilm(writeProtection as AnyScene, 'hero-film-protection');
// The AI take is a scene of its own: `heroFilmAi.ts`.
export const heroFilmMap = forFilm(databaseMap as AnyScene, 'hero-film-map');
// The reference peek: an order's customerId opens the customer beside it, and that customer's
// referral opens a second peek. The showcase's first segment films it on the `shop` database.
export const heroFilmPeek = forFilm(showcaseExplore as AnyScene, 'hero-film-peek');
export const heroFilmPalette = forFilm(commandPalette as AnyScene, 'hero-film-palette');
export const heroFilmMonitor = forFilm(clusterMonitor as AnyScene, 'hero-film-monitor');
export const heroFilmGenerate = forFilm(generateData as AnyScene, 'hero-film-generate');
// The custom theme half: one brand colour typed, and the whole app recoloured from it.
export const heroFilmThemeCustom = forFilm(themesCustom as AnyScene, 'hero-film-theme-custom');

/**
 * Three themes and back over the same workspace, for the film. `themes-custom` walks four themes
 * with long pauses and then builds a fifth, which is right for its own page and too slow here.
 * Each beat is set as the theme is picked, so a beat label is the moment the window recolours, and
 * each theme then holds for 1.4 s. The pointer waits over the theme button before the first beat.
 */
const FLIPS = [
  { id: 'arctic-light', beat: 'light' },
  { id: 'nord-aurora', beat: 'nord' },
  { id: 'ember-glow', beat: 'ember glow' },
  { id: 'monghoul-dark', beat: 'back to dark' }
];

export const heroFilmThemes = forFilm(
  {
    ...(themesCustom as AnyScene),
    description: 'Flip the workspace through three themes, fast, for the home film',
    pace: { pointer: 0.6 },
    async act({ a, state }) {
      const { connectionId } = state as { connectionId: string };
      a.beat('a workspace to look at');
      await a.click(
        test(`tree-node-${encodeTreeId('collection', connectionId, 'ecommerce', 'orders')}`),
        { double: true }
      );
      await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1200 });
      await a.hover(test('footer-theme-btn'));
      await a.read(600);
      for (const step of FLIPS) {
        await a.click(test('footer-theme-btn'));
        await a.waitFor(test(`theme-option-${step.id}`), { settle: 200 });
        a.beat(step.beat);
        await a.click(test(`theme-option-${step.id}`));
        await a.read(1400);
      }
    }
  } as AnyScene,
  'hero-film-themes'
);
