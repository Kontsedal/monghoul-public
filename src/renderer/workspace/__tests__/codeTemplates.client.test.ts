import { codeTemplates } from '@renderer/workspace/codeTemplates';
import { getDefaultSnippets } from '@shared/snippetDefaults';
import { describe, expect, it } from 'vitest';

describe('codeTemplates', () => {
  const collectionName = 'users';

  describe('getDefault', () => {
    it('returns interpolated default query code', () => {
      const code = codeTemplates.getDefault(collectionName);
      expect(code).toContain("db.collection('users')");
      expect(code).not.toContain('{{collectionName}}');
    });

    it('escapes a name with a quote for its single-quoted string', () => {
      expect(codeTemplates.getDefault("it's")).toContain("db.collection('it\\'s')");
    });

    it('uses the find-all template', () => {
      const code = codeTemplates.getDefault(collectionName);
      expect(code).toContain('.find({})');
      expect(code).toContain('.limit(100)');
    });
  });

  describe('findMany', () => {
    it('returns all defaults with interpolated collection name', () => {
      const defaults = getDefaultSnippets();
      const templates = codeTemplates.findMany(collectionName);

      expect(templates.length).toBe(defaults.length);
      for (const t of templates) {
        expect(t.code).not.toContain('{{collectionName}}');
        expect(t.code).toContain("'users'");
      }
    });

    it('returns templates with id, name, description, code', () => {
      const templates = codeTemplates.findMany(collectionName);
      for (const t of templates) {
        expect(t.id).toBeDefined();
        expect(t.name).toBeDefined();
        expect(t.description).toBeDefined();
        expect(t.code).toBeDefined();
      }
    });
  });

  describe('findById', () => {
    it('returns a specific template by id', () => {
      const template = codeTemplates.findById('find-all', collectionName);
      expect(template).toBeDefined();
      expect(template!.name).toBe('Find All');
      expect(template!.code).toContain("'users'");
    });

    it('returns undefined for unknown id', () => {
      const template = codeTemplates.findById('nonexistent', collectionName);
      expect(template).toBeUndefined();
    });
  });

  describe('getAll', () => {
    it('returns templates without interpolation', () => {
      const templates = codeTemplates.getAll();
      for (const t of templates) {
        expect(t.code).toContain('{{collectionName}}');
      }
    });
  });

  describe('getSnippets', () => {
    it('returns non-default snippets with interpolation', () => {
      const snippets = codeTemplates.getSnippets(collectionName);

      // Should not include the default query
      for (const s of snippets) {
        expect(s.code).not.toContain('{{collectionName}}');
      }

      // Should have fewer items than total (excludes default query)
      const defaults = getDefaultSnippets();
      const defaultQueryCount = defaults.filter((d) => d.isDefaultQuery).length;
      expect(snippets.length).toBe(defaults.length - defaultQueryCount);
    });

    it('includes expected snippet types', () => {
      const snippets = codeTemplates.getSnippets(collectionName);
      const names = snippets.map((s) => s.name);

      expect(names).toContain('Insert Document');
      expect(names).toContain('Group By');
      expect(names).toContain('Date Range');
    });
  });
});
