/**
 * Unwraps `sqliteFormController`'s signals into the plain values its view reads, and owns the
 * form event, which is React's concern.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  SqliteFormTab,
  SqliteTestState,
  sqliteFormController
} from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller';
import type {
  SqliteDraft,
  SqliteFormErrors
} from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.draft';
import { type FormEvent, useMemo } from 'react';

export type SqliteFormApi = CtrlApi<typeof sqliteFormController>;

export interface SqliteFormModel {
  mode: 'add' | 'edit';
  draft: SqliteDraft;
  update(patch: Partial<SqliteDraft>): void;
  errors: SqliteFormErrors;
  formError: string | null;
  activeTab: SqliteFormTab;
  setActiveTab(tab: SqliteFormTab): void;
  openFile(): void;
  newFile(): void;
  testState: SqliteTestState;
  testConnection(): void;
  cancelTest(): void;
  isLoading: boolean;
  handleSubmit(event: FormEvent): void;
  cancel(): void;
  staleSave: boolean;
  reloading: boolean;
  profileDeleted: boolean;
  reloadProfile(): void;
}

export function useSqliteFormBridge(api: SqliteFormApi): SqliteFormModel {
  const draft = useValue(api.draft);
  const errors = useValue(api.errors);
  const formError = useValue(api.formError);
  const activeTab = useValue(api.activeTab);
  const testState = useValue(api.testState);
  const isLoading = useValue(api.isLoading);
  const staleSave = useValue(api.staleSave);
  const reloading = useValue(api.reloading);
  const profileDeleted = useValue(api.profileDeleted);

  return useMemo(
    () => ({
      mode: api.mode,
      draft,
      update: api.update,
      errors,
      formError,
      activeTab,
      setActiveTab: api.showTab,
      openFile: () => void api.openFile(),
      newFile: () => void api.newFile(),
      testState,
      testConnection: () => void api.testConnection(),
      cancelTest: api.cancelTest,
      isLoading,
      handleSubmit: (event: FormEvent) => void api.submit(event),
      cancel: api.cancel,
      staleSave,
      reloading,
      profileDeleted,
      reloadProfile: () => void api.reloadProfile()
    }),
    [
      api,
      draft,
      errors,
      formError,
      activeTab,
      testState,
      isLoading,
      staleSave,
      reloading,
      profileDeleted
    ]
  );
}
