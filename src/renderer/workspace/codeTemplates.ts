import { getDefaultSnippets, type SnippetDefault } from '../../shared/snippetDefaults';
import { fillCollectionName } from '../../shared/snippetPlaceholder';

export interface CodeTemplate {
  id: string;
  name: string;
  description: string;
  code: string;
}

const defaults = getDefaultSnippets();
const defaultQuery = defaults.find((s) => s.isDefaultQuery) ?? defaults[0]!;
const snippetItems = defaults.filter((s) => !s.isDefaultQuery);

/** The name escaped for the place its placeholder stands. */
function interpolate(code: string, collectionName: string): string {
  return fillCollectionName(code, collectionName);
}

function toTemplate(s: SnippetDefault, collectionName: string): CodeTemplate {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    code: interpolate(s.code, collectionName)
  };
}

export const codeTemplates = {
  findMany: (collectionName: string): CodeTemplate[] => {
    return defaults.map((s) => toTemplate(s, collectionName));
  },

  findById: (id: string, collectionName: string): CodeTemplate | undefined => {
    const snippet = defaults.find((s) => s.id === id);
    if (!snippet) return undefined;
    return toTemplate(snippet, collectionName);
  },

  getDefault: (collectionName: string): string => {
    return interpolate(defaultQuery.code, collectionName);
  },

  getAll: (): CodeTemplate[] => {
    return defaults.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      code: s.code
    }));
  },

  getSnippets: (collectionName: string): CodeTemplate[] => {
    return snippetItems.map((s) => toTemplate(s, collectionName));
  }
};
