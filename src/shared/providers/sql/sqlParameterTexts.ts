/**
 * The words of a query parameter with no value: the sidecar's refusal and the
 * draft's toast say the same. PostgreSQL names `$2`, ClickHouse the name of `{name:Type}`.
 */

/** `$2`, `$2 and $3`, `$2, $3 and $4`; at most five names. */
function nameList(names: readonly string[]): string {
  const shown = names.slice(0, 5);
  const more = names.length - shown.length;
  const parts = more > 0 ? [...shown, `${more} more`] : shown;
  return parts.length === 1
    ? (parts[0] as string)
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

export const parametersMissingText = (names: readonly string[]) =>
  `Enter a value for ${nameList(names)}.`;
