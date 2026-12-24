import { typescript } from 'monaco-editor';
import {
  buildInjectedTypeFiles,
  SANDBOX_BSON_ALIASES,
  SANDBOX_GLOBALS_TYPES,
  SANDBOX_WEB_GLOBALS_TYPES
} from './injectedTypes';
import { MONGODB_TYPES_TEMPLATE } from './mongodbTypesTemplate';

/**
 * The query editor's global TypeScript setup. Monaco keeps these options and libraries per
 * LANGUAGE, not per editor, so every query editor shares them; `queryEditor.tsx` calls both
 * functions when an editor mounts, and a second call replaces a library under the same filename.
 */

/** The diagnostics and compiler options for query code. */
export function configureTypeScriptCompiler(): void {
  // Configure Monaco for JavaScript/TypeScript using the modern API
  // Disable some features to prevent worker errors that cause editor blinking
  try {
    typescript.typescriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      noSuggestionDiagnostics: false,
      // TS1108: "A 'return' statement can only be used within a function body"
      // The editor shows bare code, but at runtime it's wrapped in an async IIFE,
      // so `return` is valid.
      // TS2451/TS2300: "Cannot redeclare block-scoped variable" / "Duplicate
      // identifier" — each tab is `query-${tabId}.ts` but query code has no
      // import/export, so TS treats every tab as a global ambient script and
      // their top-level `const`/`let`/function declarations collide across
      // tabs. At runtime each query runs in its own fresh sandbox, so these
      // are false positives.
      diagnosticCodesToIgnore: [1108, 80007, 1375, 1378, 2451, 2300]
    });

    // Configure compiler options with type checking.
    // `baseUrl` + `paths` anchor the module resolver on our virtual
    // `file:///node_modules/...` tree so `import('@faker-js/faker')`,
    // `import('luxon')`, etc. inside the injected global declarations
    // actually find the registered .d.ts files.
    typescript.typescriptDefaults.setCompilerOptions({
      target: typescript.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      moduleResolution: typescript.ModuleResolutionKind.NodeJs,
      module: typescript.ModuleKind.CommonJS,
      noEmit: true,
      esModuleInterop: true,
      allowJs: true,
      strict: true, // Enable strict mode for better type checking
      noImplicitAny: true,
      strictNullChecks: true,
      // `es2020` alone. The `webworker` lib would type the URL / fetch / TextEncoder family
      // the sandbox passes in, and bring the entire worker global scope along, almost none
      // of which exists in a query: every object-key completion would carry
      // `XMLHttpRequestEventTarget`, `RTCTransformEvent` and the like, against `FEATURES.md`
      // §3.2's rule that a position is offered only what MongoDB accepts there.
      // `SANDBOX_WEB_GLOBALS_TYPES` declares the eleven globals that are really there.
      lib: ['es2020'],
      baseUrl: 'file:///',
      paths: {
        '@faker-js/faker': ['node_modules/@faker-js/faker/dist/index.d.ts'],
        luxon: ['node_modules/luxon/index.d.ts'],
        dayjs: ['node_modules/dayjs/index.d.ts'],
        'dayjs/plugin/*': ['node_modules/dayjs/plugin/*.d.ts'],
        lodash: ['node_modules/lodash/index.d.ts'],
        'lodash/fp': ['node_modules/lodash/fp.d.ts'],
        zod: ['node_modules/zod/index.d.ts'],
        bson: ['node_modules/bson/bson.d.ts']
      }
    });
  } catch (error) {
    // Silently handle errors to prevent editor blinking
    console.warn('Failed to configure TypeScript defaults:', error);
  }
}

/** The sandbox globals, the BSON aliases, the library types and the MongoDB types. */
export function registerSandboxTypeLibraries(): void {
  // The two hand-written ambient blocks are plain template strings in this bundle, so they
  // register synchronously.
  try {
    typescript.typescriptDefaults.addExtraLib(
      SANDBOX_GLOBALS_TYPES,
      'ts:filename/sandbox-globals.d.ts'
    );
    typescript.javascriptDefaults.addExtraLib(
      SANDBOX_GLOBALS_TYPES,
      'ts:filename/sandbox-globals.d.ts'
    );
    typescript.typescriptDefaults.addExtraLib(
      SANDBOX_BSON_ALIASES,
      'ts:filename/sandbox-bson-aliases.d.ts'
    );
    typescript.javascriptDefaults.addExtraLib(
      SANDBOX_BSON_ALIASES,
      'ts:filename/sandbox-bson-aliases.d.ts'
    );
    typescript.typescriptDefaults.addExtraLib(
      SANDBOX_WEB_GLOBALS_TYPES,
      'ts:filename/sandbox-web-globals.d.ts'
    );
    typescript.javascriptDefaults.addExtraLib(
      SANDBOX_WEB_GLOBALS_TYPES,
      'ts:filename/sandbox-web-globals.d.ts'
    );
  } catch (error) {
    console.warn('Failed to add injected library types:', error);
  }

  // Register package-shipped types for faker / luxon / dayjs / lodash so Monaco autocomplete
  // stays in lockstep with whatever versions are installed in node_modules.
  // `buildInjectedTypeFiles` awaits a chunk (1691 KB of .d.ts source — see ./injectedTypes.ts),
  // so this is fire-and-forget: the editor is interactive without it and the TS worker picks
  // the libs up whenever they land. `.catch` rather than `try/catch`, because the throw is not
  // synchronous.
  void buildInjectedTypeFiles()
    .then((files) => {
      for (const { filename, content } of files) {
        typescript.typescriptDefaults.addExtraLib(content, filename);
        typescript.javascriptDefaults.addExtraLib(content, filename);
      }
    })
    .catch((error) => {
      console.warn('Failed to add injected library types:', error);
    });

  const mongoDBTypesWithFakerLuxon = MONGODB_TYPES_TEMPLATE;

  try {
    typescript.typescriptDefaults.addExtraLib(
      mongoDBTypesWithFakerLuxon,
      'ts:filename/mongodb.d.ts'
    );
  } catch (error) {
    console.warn('Failed to add MongoDB types:', error);
  }
}
