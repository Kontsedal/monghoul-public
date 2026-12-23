/**
 * The types of a draft's query parameters as the server reads them
 * (`providerTabs.describeParameters`): PostgreSQL prepares each statement with a `$n` and reports
 * the inferred types for the strip's labels and inputs; ClickHouse writes types in the text, so its
 * answer is `none`. Types never enter the request (`typeOid` stays null), so a describe changes no
 * request or review digest. The answer names the target it read (`SqlParameterTypesAnswer`), and
 * the renderer takes it only if the draft still has that target.
 */

/** One parameter's type. */
export interface SqlParameterType {
  /** The server's name of the type: `integer`, `order_status`, `timestamp with time zone`. */
  type: string;
  /** A domain's base type; else the type itself. */
  base: string;
  /**
   * PostgreSQL's `pg_type.typcategory` of the base type: `N` number, `B` boolean, `D` date and
   * time, `E` enum, `A` array, `S` string, and others.
   */
  category: string;
  /** An enum's labels in their order; absent for another type and for more than 500 labels. */
  labels?: string[];
}

export type SqlParameterTypes =
  | {
      state: 'described';
      /** The type of each parameter the server told, by name (`"1"` for `$1`). */
      types: Record<string, SqlParameterType>;
      /**
       * Why the server could not tell a parameter's type, by name: the error of the statement
       * that uses it (`could not determine data type of parameter $2`, a missing table).
       */
      unknown: Record<string, string>;
    }
  | {
      state: 'none';
      /**
       * `engine`: the engine reads its types from the text. `locked`: the profile needs its
       * password, so nothing connected. `unparsed`: the text does not parse. `failed`: the server
       * could not be asked.
       */
      reason: 'engine' | 'locked' | 'unparsed' | 'failed';
    };

/** The draft target an answer holds for. */
interface SqlParameterTypesTarget {
  connectionId: string;
  /** The profile revision the server read; null when no profile was read. */
  revision: number | null;
  database: string;
  schema: string | null;
}

/** `providerTabs.describeParameters`' answer: the types and the target they hold for. */
export type SqlParameterTypesAnswer = SqlParameterTypes & { target: SqlParameterTypesTarget };
