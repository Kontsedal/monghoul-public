/**
 * A tab or a favorite as an assistant reads it: each saved query parameter
 * keeps its name and type and loses its value, so an assistant with AI Access never reads what the
 * user typed. Anything with no `request.parameters` passes as it is.
 */
export function withoutParameterValues<T>(item: T): T {
  if (item === null || typeof item !== 'object') return item;
  const request = (item as { request?: unknown }).request;
  if (request === null || typeof request !== 'object') return item;
  const parameters = (request as { parameters?: unknown }).parameters;
  if (!Array.isArray(parameters)) return item;
  return {
    ...item,
    request: {
      ...request,
      parameters: parameters.map((parameter) => {
        if (parameter === null || typeof parameter !== 'object') return parameter;
        const { text: _text, ...kept } = parameter as Record<string, unknown>;
        return kept;
      })
    }
  };
}
