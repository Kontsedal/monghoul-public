/**
 * The PostgreSQL connection form's props, test state and view contract: the SQL
 * form's (`../sql/sqlForm.types.ts`), which every SQL engine's form shares.
 */
export type {
  AppliedUrl,
  PasteUrlState,
  SqlFormModel as PostgresqlFormModel,
  SqlFormProps as PostgresqlFormProps,
  SqlTestState as PostgresqlTestState
} from '../sql/sqlForm.types';
