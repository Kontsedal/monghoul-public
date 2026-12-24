import { transformer } from '@shared/transformer';

/**
 * An answer as the HTTP link sends it. The server suites call the routes through tRPC's direct
 * caller, which hands back the handler's object as it is. Over HTTP tRPC runs the router's
 * transformer (`src/shared/transformer.ts`), then `JSON.stringify`, so a key whose value is
 * `undefined` is gone and a `Date` is an ISO string.
 */
export function wireText(answer: unknown): string {
  return JSON.stringify(transformer.serialize(answer)) ?? '';
}

/**
 * The secrets whose value occurs anywhere in the answer as the HTTP link sends it: an empty list
 * when none leaves the sidecar. `control` is a value the answer does hold, such as a host name.
 * It throws when the control is missing, because a check that cannot find a known value in the
 * text cannot prove that a secret is absent from it.
 */
export function secretsOnTheWire(
  answer: unknown,
  { secrets, control }: { secrets: readonly string[]; control: string }
): string[] {
  if (secrets.length === 0 || secrets.some((secret) => secret.length === 0)) {
    throw new Error('name each secret by a value that is not empty');
  }
  const text = wireText(answer);
  // JSON escapes a quote or a backslash, so a value is looked for as JSON writes it too.
  const occurs = (value: string) =>
    text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1));
  if (control.length === 0 || !occurs(control)) {
    throw new Error(`the control ${JSON.stringify(control)} is not in the answer`);
  }
  return secrets.filter(occurs);
}
