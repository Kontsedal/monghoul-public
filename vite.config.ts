import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import monacoEditorPlugin from 'vite-plugin-monaco-editor-esm';
import pkg from './package.json' with { type: 'json' };

/**
 * Recursively collect every `.d.ts` file under `root`, skipping the listed
 * sub-directories. Returned paths are relative to the project root.
 */
function collectDts(root: string, skip: string[] = []): string[] {
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const rel = relative(process.cwd(), full);
      if (skip.some((s) => rel.includes(s))) continue;
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (entry.endsWith('.d.ts')) results.push(rel);
    }
  };
  walk(root);
  return results;
}

/**
 * Load `.d.ts` files from node_modules as raw strings. Needed because TS
 * refuses to import `.d.ts` as code (TS6137) even with Vite's `?raw` query,
 * and `@types/` subpath imports collide with the canonical package path.
 * We use a virtual module so QueryEditor can inject package-shipped types
 * into Monaco without bundling them as modules.
 */
function editorTypesPlugin(): Plugin {
  const VIRTUAL_ID = 'virtual:editor-injected-types';
  const RESOLVED_ID = `\0${VIRTUAL_ID}`;
  const files: { import: string; path: string }[] = [
    // @faker-js/faker is slurped as a tree below — its core chunk filename is
    // content-hashed and changes every release, so it must not be hardcoded.
    // luxon — types live in @types/luxon
    { import: 'luxon/index', path: 'node_modules/@types/luxon/index.d.ts' },
    { import: 'luxon/luxon', path: 'node_modules/@types/luxon/src/luxon.d.ts' },
    {
      import: 'luxon/datetime',
      path: 'node_modules/@types/luxon/src/datetime.d.ts'
    },
    {
      import: 'luxon/duration',
      path: 'node_modules/@types/luxon/src/duration.d.ts'
    },
    { import: 'luxon/info', path: 'node_modules/@types/luxon/src/info.d.ts' },
    {
      import: 'luxon/interval',
      path: 'node_modules/@types/luxon/src/interval.d.ts'
    },
    { import: 'luxon/misc', path: 'node_modules/@types/luxon/src/misc.d.ts' },
    {
      import: 'luxon/settings',
      path: 'node_modules/@types/luxon/src/settings.d.ts'
    },
    { import: 'luxon/zone', path: 'node_modules/@types/luxon/src/zone.d.ts' },
    { import: 'luxon/util', path: 'node_modules/@types/luxon/src/_util.d.ts' },
    // dayjs (ships its own types)
    { import: 'dayjs/index', path: 'node_modules/dayjs/index.d.ts' },
    {
      import: 'dayjs/localeIndex',
      path: 'node_modules/dayjs/locale/index.d.ts'
    },
    {
      import: 'dayjs/localeTypes',
      path: 'node_modules/dayjs/locale/types.d.ts'
    },
    {
      import: 'dayjs/plugin/utc',
      path: 'node_modules/dayjs/plugin/utc.d.ts'
    },
    {
      import: 'dayjs/plugin/timezone',
      path: 'node_modules/dayjs/plugin/timezone.d.ts'
    },
    {
      import: 'dayjs/plugin/relativeTime',
      path: 'node_modules/dayjs/plugin/relativeTime.d.ts'
    },
    {
      import: 'dayjs/plugin/duration',
      path: 'node_modules/dayjs/plugin/duration.d.ts'
    },
    {
      import: 'dayjs/plugin/isBetween',
      path: 'node_modules/dayjs/plugin/isBetween.d.ts'
    },
    {
      import: 'dayjs/plugin/isSameOrAfter',
      path: 'node_modules/dayjs/plugin/isSameOrAfter.d.ts'
    },
    {
      import: 'dayjs/plugin/isSameOrBefore',
      path: 'node_modules/dayjs/plugin/isSameOrBefore.d.ts'
    },
    {
      import: 'dayjs/plugin/weekOfYear',
      path: 'node_modules/dayjs/plugin/weekOfYear.d.ts'
    },
    // lodash — types live in @types/lodash
    { import: 'lodash/index', path: 'node_modules/@types/lodash/index.d.ts' },
    {
      import: 'lodash/common',
      path: 'node_modules/@types/lodash/common/common.d.ts'
    },
    {
      import: 'lodash/array',
      path: 'node_modules/@types/lodash/common/array.d.ts'
    },
    {
      import: 'lodash/collection',
      path: 'node_modules/@types/lodash/common/collection.d.ts'
    },
    {
      import: 'lodash/date',
      path: 'node_modules/@types/lodash/common/date.d.ts'
    },
    {
      import: 'lodash/function',
      path: 'node_modules/@types/lodash/common/function.d.ts'
    },
    {
      import: 'lodash/lang',
      path: 'node_modules/@types/lodash/common/lang.d.ts'
    },
    {
      import: 'lodash/math',
      path: 'node_modules/@types/lodash/common/math.d.ts'
    },
    {
      import: 'lodash/number',
      path: 'node_modules/@types/lodash/common/number.d.ts'
    },
    {
      import: 'lodash/object',
      path: 'node_modules/@types/lodash/common/object.d.ts'
    },
    {
      import: 'lodash/seq',
      path: 'node_modules/@types/lodash/common/seq.d.ts'
    },
    {
      import: 'lodash/string',
      path: 'node_modules/@types/lodash/common/string.d.ts'
    },
    {
      import: 'lodash/util',
      path: 'node_modules/@types/lodash/common/util.d.ts'
    },
    // lodash/fp — functional/curried variant (large 350KB file; no split, simple)
    { import: 'lodash/fp', path: 'node_modules/@types/lodash/fp.d.ts' }
  ];

  // Directory trees to slurp wholesale. Each file is keyed by its path
  // relative to `node_modules/` so injectedTypes.ts can reconstruct the
  // virtual file layout TS needs to resolve imports between split .d.ts
  // files (e.g. zod's `v4/classic/external.d.ts` → `./schemas.d.ts`).
  const treeRoots = [
    // @faker-js/faker — ships its own types, but the core chunk is content-hashed
    // (e.g. `index-BSUsvzGS.d.ts`) and the name changes every release, so slurp the
    // dist root instead of hardcoding it. Skip the per-locale re-export files — the
    // query sandbox only exposes the `faker` global, not `@faker-js/faker/locale/*`.
    { root: 'node_modules/@faker-js/faker/dist', skip: ['locale'] },
    // zod v4 — main types + all v4 files (skip v3, locales, mini).
    { root: 'node_modules/zod', skip: ['v3', 'locales', 'mini'] },
    // bson (single file, but use collect for consistency)
    { root: 'node_modules/bson', skip: [] }
  ];

  return {
    name: 'editor-injected-types',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
      return undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const entries: [string, string][] = files.map((f) => [
        f.import,
        readFileSync(resolve(f.path), 'utf8')
      ]);
      for (const { root, skip } of treeRoots) {
        for (const file of collectDts(root, skip)) {
          const key = `tree:${relative('node_modules', file)}`;
          entries.push([key, readFileSync(resolve(file), 'utf8')]);
        }
      }
      const object = entries
        .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
        .join(',\n');
      return `export const EDITOR_INJECTED_TYPES = Object.freeze({\n${object}\n});\n`;
    }
  };
}

/**
 * Give Monaco's `editorWorkerService` worker a real bundled chunk IN THE BUILD.
 *
 * Monaco asks its bundler for that worker through a bare `new URL(…, import.meta.url)`
 * rather than a `new Worker(new URL(…))` (`editorWorkerService.js`), so Vite classifies
 * `editorWebWorkerMain.js` as an ASSET instead of a worker entry: it inlined the file's eight
 * lines of unbundled source into a `data:text/javascript;base64,…` URL, relative import
 * specifiers and all. A `data:` module cannot resolve `../../../base/common/worker/…`, so the
 * worker threw on load and every editor-worker feature in the packaged app failed silently —
 * most visibly the Document Diff and Logs diff panes, whose `computeDiff` never resolved, so
 * Monaco drew both documents with no diff at all. `bun run dev` was unaffected, because there
 * `vite-plugin-monaco-editor-esm` answers the `editorWorkerService` label from
 * `MonacoEnvironment.getWorkerUrl` and `esmModuleLocationBundler` is never consulted.
 *
 * `?worker&url` is the fix: it makes Vite bundle the worker into its own chunk and hand back a
 * URL, which is what the descriptor wanted. `apply: 'build'` keeps this off the dev path
 * deliberately: dev already answers the worker label through the plugin in `plugins`.
 *
 * It patches a dependency by string match, so it FAILS THE BUILD rather than degrading if the
 * string moves in a Monaco upgrade: silence is exactly how the data-URL worker survived.
 */
function monacoEditorWorkerPlugin(): Plugin {
  const NEEDLE =
    "esmModuleLocationBundler: () => new URL('../../common/services/editorWebWorkerMain.js', import.meta.url)";
  // RELATIVE, resolved against `editorWorkerService.js` itself — the same path the descriptor
  // names. A bare `monaco-editor/esm/…?worker&url` specifier does not resolve: the package's
  // `exports` map sends `./*` to `./esm/vs/*.js`, so the path and its `?worker&url` query name no
  // file and rolldown reports "failed to resolve import".
  const WORKER_ID = '../../common/services/editorWebWorkerMain.js?worker&url';
  let patched = false;
  let sawMonaco = false;

  return {
    name: 'monghoul-monaco-editor-worker',
    apply: 'build',
    transform(code, id) {
      // `sawMonaco` is what keeps the buildEnd guard from being coupled to who imports what.
      // This config is loaded by the Storybook build too (`.storybook/main.ts` takes Vite's
      // resolved config and adds to it), and that build reaches Monaco only because some story
      // happens to render an editor — so an unconditional guard would turn "the last
      // Monaco-using story was deleted" into a build failure about the editor worker.
      if (id.includes('monaco-editor')) sawMonaco = true;
      if (!/vs[/\\]editor[/\\]browser[/\\]services[/\\]editorWorkerService\.js$/.test(id)) {
        return null;
      }
      if (!code.includes(NEEDLE)) {
        throw new Error(
          `[monghoul-monaco-editor-worker] Monaco's editorWorkerService no longer contains the ` +
            `esmModuleLocationBundler call this plugin rewrites. Re-check ` +
            `editorWorkerService.js against monaco-editor's current source: unpatched, the ` +
            `editor worker ships as an inlined data: URL and every diff view renders blank.`
        );
      }
      patched = true;
      return {
        code:
          `import __monghoulEditorWorkerUrl from ${JSON.stringify(WORKER_ID)};\n` +
          code.replace(
            NEEDLE,
            'esmModuleLocationBundler: () => new URL(__monghoulEditorWorkerUrl, import.meta.url)'
          ),
        map: null
      };
    },
    buildEnd() {
      if (sawMonaco && !patched) {
        throw new Error(
          '[monghoul-monaco-editor-worker] This build loaded monaco-editor but its ' +
            'editorWorkerService was never transformed, so the editor worker would ship broken. ' +
            'Did the module id move, or is a Monaco submodule now imported without it?'
        );
      }
    }
  };
}

/** A `node_modules/<pkg>/` matcher that tolerates either path separator. */
function dep(...names: string[]): RegExp {
  return new RegExp(`node_modules[/\\\\](?:${names.join('|')})[/\\\\]`);
}

/** True for stylesheet module ids, which must never be grouped into a JS chunk (see below). */
const isStylesheet = (id: string) => /\.(?:css|scss|sass|less|styl)(?:\?.*)?$/.test(id);

/** A group whose `test` also excludes stylesheets and records ids when CHUNK_DEBUG is set. */
function group(name: string, test: (id: string) => boolean, extra: object = {}) {
  return {
    name,
    test: (id: string) => {
      if (process.env['CHUNK_DEBUG']) appendFileSync(process.env['CHUNK_DEBUG'], `${id}\n`);
      return !isStylesheet(id) && test(id);
    },
    ...extra
  };
}

/**
 * How the output is split into chunks, and why it is `codeSplitting` rather than `manualChunks`.
 *
 * ## Read this before editing: four separate accidents here cost 6.5 MB of boot time
 *
 * Whatever ends up statically reachable from the entry chunk is parsed and executed before the
 * webview can paint. `scripts/checks/boot-budget.ts` asserts the result on every build, and it exists
 * because all four of the following were invisible in review and invisible to typecheck, lint
 * and every test:
 *
 * 1. **`manualChunks` names are hints; `codeSplitting` names are not.** Vite emulates
 *    `manualChunks` on top of this API with `entriesAware` set, which regroups a single named
 *    group by which entries reach it and then *merges small subgroups into the closest
 *    neighbour*. That is how `react` — explicitly assigned to `vendor` — shipped inside the
 *    `echarts` chunk, and how four separate `monaco-core-*` names collapsed back into one 3.6 MB
 *    chunk. Groups here are declared natively so a name means a chunk.
 * 2. **Vite's own helpers must be claimed.** `\0vite/preload-helper.js` has no `node_modules` in
 *    its id, so it matched nothing and rolldown filed it into the Monaco chunk. Since the entry
 *    needs that helper for every dynamic import, the entry statically imported 3.6 MB of Monaco
 *    to reach a 20-line function.
 * 3. **A stylesheet is not JavaScript.** Grouping one into a JS chunk makes every importer of
 *    the stylesheet statically import that whole chunk. `main.tsx` imports three stylesheets from
 *    node_modules (two `@fontsource-variable` packages and simplebar's), and a catch-all
 *    `node_modules → vendor` rule put them in `vendor` — which is how the entry ended up with a
 *    bare `import "./vendor.js"` pulling 1.9 MB of unrelated vendor JS, plus echarts behind it.
 *    Hence `isStylesheet` on every group.
 * 4. **`@monaco-editor` must be matched before bare `monaco-editor`.** A substring test for
 *    `monaco-editor` also matches `@monaco-editor/react`, so the React wrapper landed in Monaco's
 *    chunk and dragged React's chunk in behind it. Priorities below encode the ordering.
 *
 * See `.wiki/decisions/boot-critical-path.md` and `.wiki/pitfalls/vite-monaco-optimize-chunk.md`.
 */
function chunkGroups() {
  return [
    // (2) Vite's runtime helpers, and (the shell's irreducible runtime) React. `main.tsx` imports
    // React statically, so THIS chunk is the boot budget — nothing else may join it.
    // One group, not two: two groups sharing a name produce two chunks (rolldown deduplicates
    // the *names*, not the groups), and the entry would then statically import both.
    group(
      'boot',
      (id) =>
        /vite[/\\](?:preload-helper|modulepreload-polyfill)/.test(id) ||
        dep('react', 'react-dom', 'scheduler').test(id),
      { priority: 100 }
    ),

    // (4) The wrapper before the editor.
    group('monaco-vendor', (id) => dep('@monaco-editor').test(id), { priority: 90 }),

    /**
     * Monaco. These are the ONLY groups here that keep `includeDependenciesRecursively: true`.
     *
     * **A circular chunk is a crash.** In an ESM cycle a binding can be read before its initializer
     * has run, so the first mount of an editor dies with `TypeError: dt is not a constructor`.
     * Monaco's core (`vs/base`, `vs/platform`, `vs/editor/common`) is one strongly connected
     * component, so a split by size, or by language with the recursion off, makes a cycle.
     * The recursion closes each group under its dependencies, which keeps the output free of cycles.
     *
     * Monaco keeps its languages under `vs/languages/definitions/`, so the first group matches
     * nothing, and Monaco's main-thread code lands in the one `monaco` chunk. Nothing on the boot
     * path imports an editor component (see `.wiki/decisions/boot-critical-path.md`).
     *
     * `scripts/checks/boot-budget.ts` fails the build on any circular chunk. No unit test
     * loads real Monaco, so nothing else would notice one.
     *
     * See .wiki/pitfalls/vite-monaco-optimize-chunk.md
     */
    {
      name: (id: string) => {
        if (!dep('monaco-editor').test(id) || isStylesheet(id)) return null;
        const lang = id.match(/[/\\]basic-languages[/\\]([^/\\]+)[/\\]/)?.[1];
        return lang ? `monaco-lang-${lang}` : null;
      },
      priority: 85,
      includeDependenciesRecursively: true
    },
    group(
      'monaco-language-features',
      (id) => dep('monaco-editor').test(id) && /[/\\]language[/\\]/.test(id),
      { priority: 80, includeDependenciesRecursively: true }
    ),
    group('monaco', (id) => dep('monaco-editor').test(id), {
      priority: 75,
      includeDependenciesRecursively: true
    }),

    group('echarts', (id) => dep('echarts', 'echarts-for-react', 'zrender').test(id), {
      priority: 70
    }),

    // The state layer. Reached through the root chunk, which `main.tsx` imports dynamically — so
    // this deliberately is NOT in `boot`: chunk membership is what puts bytes in the entry's
    // static closure.
    group('state-vendor', (id) => dep('@kontsedal', '@preact', '@trpc').test(id), {
      priority: 60
    }),

    /**
     * The markdown/highlight stack, reached only by the markdown tab view and the post-update
     * changelog — both lazy.
     *
     * Only the TOP-LEVEL packages are named, and **do not try to add the transitive closure —
     * it has been measured twice and it is worse both times.** The instinct is to list
     * `unified`, `vfile`, `property-information`, the `micromark-*` / `mdast-util-*` /
     * `hast-util-*` families too. Results, each `bun run build:renderer && bun run
     * scripts/checks/boot-budget.ts`, against a baseline boot union of 2133 KB:
     *
     * - The whole closure → **2307 KB** and a `markdown-vendor` ↔ `vendor` CYCLE.
     * - `parse5` ALONE → **2306 KB** and the same cycle.
     *
     * The real mechanism is that the stack is split across this group and the `vendor` catch-all
     * and **the two halves are mutually dependent**: move any member out and `vendor` imports it
     * back while this group imports the utilities left behind. The only acyclic arrangements are
     * all-in-`vendor` (what happens today) and all-in-here (which the first experiment shows also
     * cycles, through vendor's own consumers of those utilities).
     *
     * **A package left unclaimed does not land in whichever chunk needs it.** Unclaimed means
     * claimed by `vendor`, which the shell needs for React and Tauri, so `micromark-*`,
     * `mdast-util-*`, `hast-util-*`, `unified` and `vfile` are on the boot path, and no regrouping
     * moves them.
     *
     * **`parse5` is not among them.** It arrives through `hast-util-raw` ← `rehype-raw`, and the
     * markdown preview renders no raw HTML, so that edge is broken rather than regrouped. That took
     * the boot union from 2115 to 1948 KB, and `parse5` is in no chunk at all.
     */
    group(
      'markdown-vendor',
      (id) =>
        dep('react-markdown', 'highlight\\.js', 'lowlight').test(id) ||
        /node_modules[/\\](?:remark|rehype)-/.test(id),
      { priority: 50 }
    ),

    /**
     * The `.d.ts` blob `editorTypesPlugin` emits — 1691 KB of TypeScript declaration SOURCE that
     * only Monaco's TS worker ever reads, awaited by `editor/mongodb/injectedTypes.ts`.
     *
     * NAMED on purpose, and the name is the point. A `FORBIDDEN_AT_BOOT` rule in
     * `scripts/checks/boot-budget.ts` can only fire on a chunk that HAS a name — that is exactly how the
     * `/^editor-/` guard sat blind while the `vendor` catch-all swallowed `acorn`
     * (`.wiki/decisions/boot-critical-path.md`). This blob is not from `node_modules`, so no
     * existing group claims it and it would otherwise be an anonymous chunk that no budget can
     * see. Matched on the resolved virtual id, which rolldown prefixes with a NUL byte.
     */
    group('editor-injected-types', (id) => id.includes('virtual:editor-injected-types'), {
      priority: 95
    }),

    // Only reached when a document or query is formatted.
    group('editor-parse-vendor', (id) => dep('acorn', 'acorn-loose').test(id), { priority: 55 }),
    group('prettier-vendor', (id) => dep('prettier').test(id), { priority: 50 }),
    // Only reached when a SQL draft is formatted; nearley is its parser runtime.
    group('sql-formatter-vendor', (id) => dep('sql-formatter', 'nearley').test(id), {
      priority: 50
    }),

    // The command palette's matcher, the colour picker and the date picker: modal- or
    // panel-scoped, none of them on the path to a first paint.
    group('widget-vendor', (id) => dep('cmdk', 'react-colorful', 'react-day-picker').test(id), {
      priority: 50
    }),

    group('dnd-vendor', (id) => dep('@dnd-kit').test(id), { priority: 50 }),

    // React Flow and what it brings (d3's zoom and drag, zustand, classcat), for the Database
    // Map's canvas only, which is `lazy()`. Left to the catch-all it lands in `vendor` and puts
    // the boot union 62 KB over its budget. `use-sync-external-store` stays in `vendor`, because
    // the shell may need it too.
    group('graph-vendor', (id) => dep('@xyflow', 'd3-[a-z-]+', 'zustand', 'classcat').test(id), {
      priority: 50
    }),

    // (3) Everything else from node_modules, stylesheets excluded.
    group('vendor', (id) => id.includes('node_modules'), { priority: 10 })
  ];
}

export default defineConfig(({ command }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version)
  },
  root: 'src/renderer',
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer'),
      '@shared': resolve('src/shared')
    }
  },
  // Relative base only for the packaged build (Tauri loads bundled files
  // relatively). The dev server is served from localhost root, so it needs an
  // absolute base — `./` would break vite-plugin-monaco-editor-esm's worker
  // middleware mount (`./monacoeditorwork/...` can't match a `/monacoeditorwork`
  // request, and the worker fetch falls through to index.html).
  base: command === 'build' ? './' : '/',
  plugins: [
    react(),
    tailwindcss(),
    editorTypesPlugin(),
    monacoEditorWorkerPlugin(),
    // DEV ONLY. The plugin esbuild-bundles monaco's web workers (editor / json /
    // ts) into standalone assets and injects `self.MonacoEnvironment.getWorkerUrl`
    // via index.html, keeping the 8.7MB `typescriptServices.js` (inside ts.worker)
    // out of Vite's dev import analysis. In the *build*, rolldown bundles monaco's workers
    // natively, and the plugin's writeBundle path math breaks
    // with this project's root/outDir/base — so we apply it for `serve` only.
    //
    // Workers via `customWorkers` with explicit `.js` paths (not `languageWorkers`):
    // the plugin's own worker entries do not resolve through monaco's `exports` map, so
    // esbuild fails "Could not resolve .../editor.worker"; the `.js` paths exist on
    // disk so the plugin hands esbuild an absolute path.
    ...(command === 'serve'
      ? [
          monacoEditorPlugin({
            languageWorkers: [],
            customWorkers: [
              {
                label: 'editorWorkerService',
                entry: 'monaco-editor/esm/vs/editor/editor.worker.js'
              },
              { label: 'json', entry: 'monaco-editor/esm/vs/language/json/json.worker.js' },
              {
                label: 'typescript',
                entry: 'monaco-editor/esm/vs/language/typescript/ts.worker.js'
              }
            ]
          })
        ]
      : [])
  ],
  optimizeDeps: {
    // Do NOT pre-bundle monaco (no `include`): one pre-bundled chunk would hold several
    // megabytes. Excluded, its main-thread modules are served one by one, and its workers
    // are handled by the plugin above. See .wiki/pitfalls/vite-monaco-optimize-chunk.md
    exclude: ['monaco-editor'],
    entries: ['main.tsx'],
    noDiscovery: false
  },
  build: {
    outDir: resolve('out/renderer'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // `codeSplitting`, not the older `advancedChunks` alias — rolldown warns on the latter,
        // and if both are given `advancedChunks` is silently ignored.
        codeSplitting: {
          /**
           * A group takes ONLY the modules its own `test` matched.
           *
           * The default (`true`) also pulls in each captured module's dependencies — which lets a
           * high-priority group steal shared low-level packages from a lower-priority one. It did:
           * the `echarts` group (priority 70) absorbed `tslib`, which `cmdk` also needs, so the
           * command palette's chunk statically imported 1.1 MB of echarts. Same mechanism put
           * Monaco's core inside a chunk every lazy tab view imports. Both were invisible in the
           * source — no import statement anywhere is to blame — and both are why
           * `scripts/checks/boot-budget.ts` asserts the built graph rather than trusting the config.
           */
          includeDependenciesRecursively: false,
          groups: chunkGroups()
        }
      }
    },
    minify: 'esbuild',
    chunkSizeWarningLimit: 1000,
    sourcemap: false
  },
  // Tauri expects a fixed port; clearScreen false keeps Tauri dev output visible.
  server: {
    // Env-overridable so a test harness can avoid a port already taken by
    // another project's dev server. Default is unchanged, so `tauri dev`
    // (which points at :5173) is unaffected unless the var is set.
    port: Number(process.env['MONGHOUL_DEV_PORT'] ?? 5173),
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**']
    }
  },
  // Allow Tauri env vars (TAURI_ENV_*) and keep existing VITE_ prefix.
  envDir: resolve('.'),
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  clearScreen: false
}));
