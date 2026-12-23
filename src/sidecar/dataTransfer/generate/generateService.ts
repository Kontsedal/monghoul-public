import { ObjectId } from 'mongodb';
import type { DocumentGenerationConfig } from '../../../shared/types';

// Loaded on demand: `dataGenerator` imports `@faker-js/faker`, whose module graph is one of the
// larger contributors to the sidecar's ~260ms of boot-time module evaluation, and this service is
// constructed at boot by `createProviderRuntime`. Actual generation runs in a worker
// (`workers/generateData.ts`, which imports it directly); the only main-process user is the
// preview below. Hence `generatePreview` is async — see its note.
const loadDataGenerator = () => import('./dataGenerator');

function serializeForPreview(doc: unknown): unknown {
  if (doc === null || doc === undefined) return doc;

  if (doc instanceof ObjectId) {
    return { $oid: doc.toHexString() };
  }

  if (doc instanceof Date) {
    return { $date: doc.toISOString() };
  }

  if (Array.isArray(doc)) {
    return doc.map(serializeForPreview);
  }

  if (typeof doc === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(doc)) {
      result[key] = serializeForPreview(value);
    }
    return result;
  }

  return doc;
}

export interface GenerateOptions {
  count: number;
  documentConfig?: DocumentGenerationConfig;
}

export class GenerateService {
  /**
   * Async only because faker is loaded on demand (see `loadDataGenerator`). The generation is
   * synchronous, and the loader resolves from the module cache after the first preview.
   */
  async generatePreview(config: DocumentGenerationConfig, count: number = 2): Promise<unknown[]> {
    const { generateDocumentFromTree } = await loadDataGenerator();
    const documents: unknown[] = [];

    for (let i = 0; i < count; i++) {
      const doc = generateDocumentFromTree(config, i);
      documents.push(serializeForPreview(doc));
    }

    return documents;
  }
}
