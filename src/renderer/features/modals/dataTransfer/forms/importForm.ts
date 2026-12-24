/**
 * The option set every import modal collects (its vocabulary is `@shared/dataTransfer`).
 *
 * Three modals share it (`ImportDatabaseModal`, `ImportCollectionModal`,
 * `ImportIntoCollectionModal`), which is why it is a composable rather than fields copy-pasted into
 * each controller — the same reason `longTask()` exists.
 *
 * No `ctx` parameter: these are plain signals with no subscriptions and nothing to dispose, so they
 * need neither controller lifetime nor `createField`'s validation machinery (the view drives them
 * with selects and checkboxes, not text inputs with errors).
 */
import { computed, type ReadSignal, type Signal, signal } from '@kontsedal/olas-core';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';

export interface ImportFormState {
  format: ImportFormat;
  writeStrategy: WriteStrategy;
  stopOnError: boolean;
  typeInference: boolean;
  csvDelimiter: string;
  csvHasHeader: boolean;
}

export interface ImportFormSignals {
  format: Signal<ImportFormat>;
  writeStrategy: Signal<WriteStrategy>;
  stopOnError: Signal<boolean>;
  typeInference: Signal<boolean>;
  csvDelimiter: Signal<string>;
  csvHasHeader: Signal<boolean>;
  /** The whole option set as one value, for passing to a mutation. */
  state: ReadSignal<ImportFormState>;
  reset(): void;
  /** Sets every option at once: a modal built again after a cover gets its options back. */
  apply(state: ImportFormState): void;
}

/** These defaults are user-visible — changing one changes what the import dialog offers. */
export function importForm(): ImportFormSignals {
  const format = signal<ImportFormat>('json');
  const writeStrategy = signal<WriteStrategy>('insert');
  const stopOnError = signal(false);
  const typeInference = signal(true);
  const csvDelimiter = signal(',');
  const csvHasHeader = signal(true);

  const state = computed<ImportFormState>(() => ({
    format: format.value,
    writeStrategy: writeStrategy.value,
    stopOnError: stopOnError.value,
    typeInference: typeInference.value,
    csvDelimiter: csvDelimiter.value,
    csvHasHeader: csvHasHeader.value
  }));

  return {
    format,
    writeStrategy,
    stopOnError,
    typeInference,
    csvDelimiter,
    csvHasHeader,
    state,
    reset() {
      format.set('json');
      writeStrategy.set('insert');
      stopOnError.set(false);
      typeInference.set(true);
      csvDelimiter.set(',');
      csvHasHeader.set(true);
    },
    apply(next) {
      format.set(next.format);
      writeStrategy.set(next.writeStrategy);
      stopOnError.set(next.stopOnError);
      typeInference.set(next.typeInference);
      csvDelimiter.set(next.csvDelimiter);
      csvHasHeader.set(next.csvHasHeader);
    }
  };
}
