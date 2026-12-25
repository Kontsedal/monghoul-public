/**
 * Every scene that can be recorded, in the order a viewer would meet them.
 *
 * A scene has to be listed here to exist — `bun run video --list` reads this, and so does
 * `--all`. Adding one is a file beside this and a line in the array.
 */
import type { AnyScene } from '../scene';
import aggregationChart from './aggregationChart';
import clickhouseBrowseQuery from './clickhouseBrowseQuery';
import clickhouseExplain from './clickhouseExplain';
import clusterMonitor from './clusterMonitor';
import commandPalette from './commandPalette';
import databaseMap from './databaseMap';
import explainToIndex from './explainToIndex';
import firstConnection from './firstConnection';
import generateData from './generateData';
import hero from './hero/hero';
import {
  heroFilmClickhouse,
  heroFilmExplain,
  heroFilmGenerate,
  heroFilmMap,
  heroFilmMongodb,
  heroFilmMonitor,
  heroFilmPalette,
  heroFilmPeek,
  heroFilmPostgresql,
  heroFilmProtection,
  heroFilmRedis,
  heroFilmSqlite,
  heroFilmThemeCustom,
  heroFilmThemes
} from './hero/heroFilm';
import heroFilmAi from './hero/heroFilmAi';
import heroFilmInlineTypes from './hero/heroFilmInlineTypes';
import heroFilmOneBug from './hero/heroFilmOneBug';
import inlineEdit from './inlineEdit';
import mcpApproval from './mcpApproval';
import postgresqlGridEdit from './postgresqlGridEdit';
import redisKeyEdit from './redisKeyEdit';
import schemaIndex from './schemaIndex';
import showcaseWork from './showcase/build';
import showcaseExplore from './showcase/explore';
import sqliteBrowseEdit from './sqliteBrowseEdit';
import themesCustom from './themesCustom';
import workspaceLayout from './workspaceLayout';
import writeProtection from './writeProtection';

export const SCENES: AnyScene[] = [
  firstConnection,
  hero,
  aggregationChart,
  explainToIndex,
  inlineEdit,
  mcpApproval,
  databaseMap,
  schemaIndex,
  generateData,
  clusterMonitor,
  writeProtection,
  workspaceLayout,
  commandPalette,
  themesCustom,
  showcaseExplore,
  showcaseWork,
  postgresqlGridEdit,
  clickhouseBrowseQuery,
  clickhouseExplain,
  sqliteBrowseEdit,
  redisKeyEdit,
  // The home film's takes (heroFilm.ts): the scenes above again, in a 16:9 window.
  heroFilmMongodb,
  heroFilmPeek,
  heroFilmInlineTypes,
  heroFilmExplain,
  heroFilmPostgresql,
  heroFilmRedis,
  heroFilmProtection,
  heroFilmAi,
  heroFilmOneBug,
  heroFilmMap,
  heroFilmPalette,
  heroFilmThemes,
  heroFilmThemeCustom,
  heroFilmClickhouse,
  heroFilmSqlite,
  heroFilmMonitor,
  heroFilmGenerate
] as AnyScene[];
