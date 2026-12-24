import { keyMenuRows } from '@renderer/features/redis/browser/redisBrowser.menu';
import { SIDEBAR_ACTION_REGISTRY } from '@renderer/features/sidebar/menu/sidebar.actions';
import {
  PLAN_RESULT_VIEWS,
  SQL_RESULT_VIEWS
} from '@renderer/features/sqlQuery/resultArea/providerQuery.resultViews';
import {
  ENGINES,
  type EngineId,
  engineTags,
  FEATURE_REGISTRY,
  featureShownFor,
  visibleResultViews
} from '@renderer/featureVisibility/featureRegistry';
import { SUPPORTED_VIEWS, ViewType } from '@renderer/results/values/resultTypes';
import type { RedisConsoleResultView } from '@shared/providers/redis/redisTab';
import { readRendererFile, rendererFiles } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * The Interface settings cover every engine. A toggle hides its feature on every engine whose
 * surface carries its id, and its row names those engines, so a wrong `engines` would tell a
 * person that a toggle does not reach an engine it does reach. For the sidebar's toggles the
 * engines come from the actions that carry the id: the target kinds name the engine.
 */

const ALL: readonly EngineId[] = ENGINES.map((engine) => engine.id);

/** The engine of a sidebar target kind; `undefined` for a kind of no one engine. */
function engineOfKind(kind: string): EngineId | undefined {
  for (const id of ['postgresql', 'clickhouse', 'sqlite', 'redis'] as const) {
    if (kind.startsWith(id)) return id;
  }
  const mongodb = ['connection', 'database', 'collection', 'index', 'indexes', 'schema'];
  return mongodb.includes(kind) || kind === 'validation' ? 'mongodb' : undefined;
}

const sorted = (engines: readonly EngineId[]) => [...engines].sort();

/** Every view a Redis console result can offer (`redisConsole.reply.ts` `supportedViews`). */
const REDIS_CONSOLE_VIEWS: readonly RedisConsoleResultView[] = ['raw', 'tree', 'table', 'chart'];

describe('each sidebar toggle names the engines whose rows it hides', () => {
  const byFeature = new Map<string, Set<EngineId>>();
  for (const id of SIDEBAR_ACTION_REGISTRY.ids) {
    const descriptor = SIDEBAR_ACTION_REGISTRY.get(id);
    if (!descriptor?.featureId) continue;
    const engines = byFeature.get(descriptor.featureId) ?? new Set<EngineId>();
    for (const kind of descriptor.targets) {
      const engine = engineOfKind(kind);
      if (engine) engines.add(engine);
    }
    byFeature.set(descriptor.featureId, engines);
  }

  for (const feature of FEATURE_REGISTRY.filter((f) => f.id.startsWith('ctx.sidebar.'))) {
    it(`${feature.id}`, () => {
      const derived = byFeature.get(feature.id);
      expect(derived, `no sidebar action carries ${feature.id}`).toBeDefined();
      expect(sorted(feature.engines ?? ALL)).toEqual(sorted([...(derived ?? [])]));
    });
  }
});

describe('the SQL and Redis rows carry their toggles (2.1.0)', () => {
  const featureOf = (actionId: string) => SIDEBAR_ACTION_REGISTRY.get(actionId)?.featureId;

  it('the table dialogs, Copy DDL, Copy as and Maintenance', () => {
    expect(featureOf('sql.table.create')).toBe('ctx.sidebar.createTable');
    expect(featureOf('sql.table.addColumn')).toBe('ctx.sidebar.createTable');
    expect(featureOf('sql.table.createLike')).toBe('ctx.sidebar.createTable');
    expect(featureOf('sql.table.createIndex')).toBe('ctx.sidebar.createIndex');
    expect(featureOf('sql.table.copyAs')).toBe('ctx.sidebar.copyAs');
    expect(featureOf('sql.table.maintenance')).toBe('ctx.sidebar.maintenance');
    expect(featureOf('catalog.copyDdl')).toBe('ctx.sidebar.copyDdl');
  });

  it("Redis's Import Keys is the Import toggle, and the key list's rows have their own", () => {
    expect(featureOf('redis.keys.import')).toBe('ctx.sidebar.import');
    const rows = keyMenuRows(false);
    expect(rows.find((row) => row.id === 'copy-base64')?.featureId).toBe('ctx.redis.copyBase64');
    expect(rows.find((row) => row.id === 'copy-name')?.featureId).toBeUndefined();
  });
});

describe("the SQL result grid's rows carry MongoDB's result toggles", () => {
  /** The `featureId` of the object literal whose `id` is `id`, read from the parse. */
  const featureOfRow = (file: SourceFile, id: string) => {
    for (const node of file.nodes()) {
      if (node.type !== 'ObjectExpression') continue;
      const value = (key: string) =>
        (node.properties as any[]).find((each) => each.key?.name === key)?.value?.value;
      if (value('id') === id) return value('featureId');
    }
    return undefined;
  };
  const menus = readRendererFile('features/sqlQuery/menus/providerResult.menus.ts');

  it('Insert Row is Clone / insert, and Show Diff is Show diff', () => {
    expect(featureOfRow(menus, 'grid.addRow')).toBe('ctx.result.cloneInsert');
    expect(featureOfRow(menus, 'result.diffRows')).toBe('ctx.result.showDiff');
  });
});

describe('every toggle hides something', () => {
  // The code with comments blanked: a toggle named only in a comment hides nothing.
  const text = rendererFiles()
    .filter((file) => !file.name.endsWith('featureRegistry.ts'))
    .map((file) => file.code)
    .join('\n');
  const usedIn = (code: string, id: string) => {
    const quoted = `['"]${id.replace(/\./g, '\\.')}['"]`;
    return new RegExp(`(featureId:\\s*|id=|isVisible\\(|: )${quoted}`).test(code);
  };

  it('the check sees a use in code and not in a comment', () => {
    const planted = sampleSource(
      'src/renderer/x.ts',
      "// featureId: 'ctx.planted.one'\nconst row = { featureId: 'ctx.planted.two' };"
    );
    expect([
      usedIn(planted.code, 'ctx.planted.one'),
      usedIn(planted.code, 'ctx.planted.two')
    ]).toEqual([false, true]);
  });

  for (const feature of FEATURE_REGISTRY) {
    // A result view's id is built from its view type (`resultViewFeatureId`).
    if (feature.id.startsWith('result.view.')) continue;
    it(feature.id, () => {
      expect(usedIn(text, feature.id), feature.id).toBe(true);
    });
  }
});

describe("each result view's tags match the engines whose results offer it", () => {
  const offered: Record<EngineId, readonly string[]> = {
    mongodb: Object.values(SUPPORTED_VIEWS).flat(),
    postgresql: [...SQL_RESULT_VIEWS, ...PLAN_RESULT_VIEWS],
    clickhouse: [...SQL_RESULT_VIEWS, ...PLAN_RESULT_VIEWS],
    sqlite: [...SQL_RESULT_VIEWS, ...PLAN_RESULT_VIEWS],
    redis: REDIS_CONSOLE_VIEWS
  };
  for (const feature of FEATURE_REGISTRY.filter((f) => f.group === 'Result views')) {
    it(feature.id, () => {
      const view = feature.id.replace('result.view.', '');
      const engines = ALL.filter((engine) => offered[engine].includes(view));
      expect(sorted(feature.engines ?? ALL)).toEqual(sorted(engines));
    });
  }
});

describe('the Interface page tags and filters', () => {
  it('names no engine for a part of every engine, one SQL for the three SQL engines', () => {
    expect(engineTags(undefined)).toEqual([]);
    expect(engineTags(['mongodb', 'postgresql', 'clickhouse', 'sqlite'])).toEqual([
      'MongoDB',
      'SQL'
    ]);
    expect(engineTags(['mongodb', 'postgresql', 'clickhouse', 'redis'])).toEqual([
      'MongoDB',
      'PostgreSQL',
      'ClickHouse',
      'Redis'
    ]);
    expect(engineTags(['redis'])).toEqual(['Redis']);
  });

  it('shows a part of every engine under any filter, and an engine part under its engine', () => {
    const redisOnly = {
      id: 'x',
      label: 'x',
      group: 'Footer' as const,
      engines: ['redis'] as const
    };
    const everyEngine = { id: 'y', label: 'y', group: 'Footer' as const };
    expect(featureShownFor(redisOnly, 'all')).toBe(true);
    expect(featureShownFor(redisOnly, 'redis')).toBe(true);
    expect(featureShownFor(redisOnly, 'mongodb')).toBe(false);
    expect(featureShownFor(everyEngine, 'sqlite')).toBe(true);
  });
});

describe('a result keeps a view that is not a chart', () => {
  const hidden =
    (...ids: string[]) =>
    (id: string) =>
      !ids.includes(id);

  it('a SQL read offers the views left on, in order', () => {
    expect(visibleResultViews(SQL_RESULT_VIEWS, hidden('result.view.raw'), ViewType.TABLE)).toEqual(
      [ViewType.TABLE, ViewType.CHART]
    );
  });

  it('a SQL read with Table and Raw hidden keeps Table, beside the chart', () => {
    expect(
      visibleResultViews(
        SQL_RESULT_VIEWS,
        hidden('result.view.table', 'result.view.raw'),
        ViewType.TABLE
      )
    ).toEqual([ViewType.TABLE, ViewType.CHART]);
  });

  it('a plan with Explain hidden offers Table and Raw', () => {
    expect(
      visibleResultViews(
        PLAN_RESULT_VIEWS,
        hidden('result.view.advanced_explain'),
        ViewType.ADVANCED_EXPLAIN
      )
    ).toEqual([ViewType.TABLE, ViewType.RAW]);
  });
});
