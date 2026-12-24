/**
 * A run's bound values in an error message. A server error can quote a value
 * the statement bound: PostgreSQL's `invalid input syntax for type integer: "abc"`, a unique
 * violation's `Key (id)=(7) already exists`. The stored log message hides each one, so the log
 * keeps no value, as the stored request keeps none. The message the user sees is not changed.
 */

const REDACTED = '[redacted]';

/** The values of a request that can show in a message: each text of one character or more. */
export function boundValuesOf(parameters: ReadonlyArray<{ text: string | null }>): string[] {
  return parameters
    .map((parameter) => parameter.text)
    .filter((text): text is string => text !== null && text.length > 0);
}

/**
 * `message` with each value hidden, the longest first: where it is quoted (`'v'`, `"v"`) or in
 * brackets (`(v)`) at any length, and anywhere when it has four characters or more, so a value
 * such as `1` in prose stays and the message stays readable.
 */
export function hideBoundValues(message: string, values: readonly string[]): string {
  let out = message;
  for (const value of [...new Set(values)].sort((a, b) => b.length - a.length)) {
    for (const [open, close] of [
      ["'", "'"],
      ['"', '"'],
      ['(', ')']
    ] as const) {
      out = out.split(`${open}${value}${close}`).join(`${open}${REDACTED}${close}`);
    }
    if (value.length >= 4) out = out.split(value).join(REDACTED);
  }
  return out;
}

/** Whether a request binds a value: a parameter with a text. A NULL quotes nothing. */
export function bindsValues(request: unknown): boolean {
  const parameters = (request as { parameters?: unknown } | null)?.parameters;
  return (
    Array.isArray(parameters) &&
    parameters.some((parameter) => typeof (parameter as { text?: unknown })?.text === 'string')
  );
}

function marked<T>(result: T): T {
  return result !== null && typeof result === 'object' ? { ...result, boundValues: true } : result;
}

/** What the mark reads of a run's input. */
interface MarkInput {
  request: unknown;
  authorization?: { kind: string };
  reviewClaim?: true;
}

/**
 * Whether a run's values can be the user's: every run that binds one, but an assistant's own run
 * (MCP authorization, no review claim), whose values the assistant sent. A user's Run
 * of an assistant's draft and an approved review can hold values the user typed.
 */
function marks(input: MarkInput): boolean {
  if (!bindsValues(input.request)) return false;
  return !(input.authorization?.kind === 'mcp' && input.reviewClaim !== true);
}

/**
 * The SQL executor with every result of a run whose values can be the user's marked
 * `boundValues`: the run's own, the one of a run that threw, and the
 * one of a refusal before the run, a write busy on its tab included.
 */
export function markBoundValues<
  E extends {
    execute(input: MarkInput, ctx: never): Promise<{ result: unknown }>;
    failedResult?(input: MarkInput, message: string): unknown;
    refusalResult?(input: MarkInput, message: string): unknown;
    refuse?(input: MarkInput): { message: string; result?: unknown } | undefined;
    writeBusy?(input: MarkInput): { message: string; result: unknown };
  }
>(executor: E): E {
  const { failedResult, refusalResult, refuse, writeBusy } = executor;
  const markOf = (input: MarkInput, result: unknown) => (marks(input) ? marked(result) : result);
  return {
    ...executor,
    async execute(input: MarkInput, ctx: never) {
      const outcome = await executor.execute(input, ctx);
      return marks(input) ? { ...outcome, result: marked(outcome.result) } : outcome;
    },
    ...(refuse
      ? {
          refuse(input: MarkInput) {
            const refusal = refuse.call(executor, input);
            if (refusal?.result === undefined) return refusal;
            return { ...refusal, result: markOf(input, refusal.result) };
          }
        }
      : {}),
    ...(failedResult
      ? {
          failedResult: (input: MarkInput, message: string) =>
            markOf(input, failedResult.call(executor, input, message))
        }
      : {}),
    ...(refusalResult
      ? {
          refusalResult: (input: MarkInput, message: string) =>
            markOf(input, refusalResult.call(executor, input, message))
        }
      : {}),
    ...(writeBusy
      ? {
          writeBusy(input: MarkInput) {
            const busy = writeBusy.call(executor, input);
            return { ...busy, result: markOf(input, busy.result) };
          }
        }
      : {})
  } as E;
}
