/**
 * Every still that can be captured from the real app.
 *
 * A still has to be listed here to exist. `bun run scene:shot --list` reads this, and so does
 * `--all`. Adding one is a file beside this and a line in the array.
 *
 * This catalog is deliberately short. A still belongs here when the picture needs the real
 * product: real documents, a real index, a real server answering. Everything else is cheaper and
 * faster as a Storybook story through `bun run shot`, which needs no Docker and no sidecar.
 */
import type { AnySceneStill } from '../still';
import {
  databaseMapFindingsStill,
  databaseMapInspectorStill,
  databaseMapStill
} from './databaseMap';
import documentDiff from './documentDiff';
import {
  clickhouseWorkspaceStill,
  postgresqlWorkspaceStill,
  redisWorkspaceStill,
  sqliteWorkspaceStill
} from './engines';
import workspace from './workspace';

export const STILLS: AnySceneStill[] = [
  workspace,
  documentDiff,
  databaseMapStill,
  databaseMapInspectorStill,
  databaseMapFindingsStill,
  clickhouseWorkspaceStill,
  postgresqlWorkspaceStill,
  sqliteWorkspaceStill,
  redisWorkspaceStill
] as AnySceneStill[];
