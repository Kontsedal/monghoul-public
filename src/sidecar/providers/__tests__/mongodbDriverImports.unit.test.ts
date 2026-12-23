import { describe, expect, it } from 'bun:test';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The MongoDB driver stays in its adapter. Only the files under `providers/mongodb/` and the files
 * named below import `mongodb` or `bson`, by any kind of import, a type import too. A new import of
 * the driver outside the adapter fails here until it is named, or until the code moves into the
 * adapter. A named file that stops importing the driver fails too, so the list stays true.
 */

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const DRIVER = /^(?:mongodb|bson)(?:\/.*)?$/;
const ADAPTER = 'src/sidecar/providers/mongodb/';

/** The file imports the driver: a static import, a re-export, an `import()` or a `require`. */
const importsDriver = (file: SourceFile) =>
  file.imports.some((each) => DRIVER.test(each.specifier));

/** The files outside the adapter that import the driver, by their path under `src/sidecar/`. */
function outsideAdapter(files: SourceFile[]): string[] {
  return files
    .filter((file) => !file.name.startsWith(ADAPTER) && importsDriver(file))
    .map((file) => file.name.slice('src/sidecar/'.length))
    .sort();
}

describe('the MongoDB driver stays in its adapter', () => {
  const files = readSources('src/sidecar', CODE);

  it('only the adapter and the named files import mongodb or bson', () => {
    // The control: the matcher finds the adapter's own imports of the driver.
    const inAdapter = files.filter((file) => file.name.startsWith(ADAPTER) && importsDriver(file));
    expect(inAdapter.length).toBeGreaterThan(20);
    expect(outsideAdapter(files)).toEqual([
      // Data transfer reads and writes MongoDB documents: Generate Data, export, import, copy.
      'dataTransfer/documentBatchWriter.ts',
      'dataTransfer/export/exportService.ts',
      'dataTransfer/generate/dataGenerator.ts',
      'dataTransfer/generate/generateService.ts',
      'dataTransfer/import/documentSource.ts',
      'dataTransfer/import/importFile.ts',
      'dataTransfer/import/importService.ts',
      'dataTransfer/import/importTypeCoercion.ts',
      'dataTransfer/transferFeature.ts',
      'dataTransfer/workerTargets.ts',
      // The transfer workers; the worker client opens the worker's own MongoClient.
      'dataTransfer/workers/copyCollection.ts',
      'dataTransfer/workers/exportCollection.ts',
      'dataTransfer/workers/workerClient.ts',
      // The Database Map scans a MongoDB database with the driver's types.
      'databaseMap/databaseMapFeature.ts',
      'databaseMap/scan/readCollection.ts',
      'databaseMap/scan/scanRunner.ts',
      // The provider catalog reads MongoDB's listings with the driver's types.
      'providers/catalog/providerCatalogService.ts'
    ]);
  });

  it('the matcher sees each kind of driver import, and skips a comment or a string', () => {
    const outside = (text: string) =>
      outsideAdapter([sampleSource('src/sidecar/query/x.ts', text)]);
    const caught = [
      "import type { Db } from 'mongodb';",
      "import { ObjectId } from 'bson';",
      "export { ObjectId } from 'mongodb';",
      "const { MongoClient } = await import('mongodb');",
      "const bson = require('bson');",
      "import { x } from 'mongodb/lib/x';"
    ].map(outside);
    expect(caught).toEqual(caught.map(() => ['query/x.ts']));
    const missed = [
      "// import { Db } from 'mongodb';\nexport {};",
      "const uri = 'mongodb://localhost:27017';",
      "import { x } from 'mongodb-connection-string-url';"
    ].map(outside);
    expect(missed).toEqual([[], [], []]);
    // A file in the adapter is not listed.
    const inside = sampleSource(`${ADAPTER}client/x.ts`, "import { Db } from 'mongodb';");
    expect(outsideAdapter([inside])).toEqual([]);
  });
});
