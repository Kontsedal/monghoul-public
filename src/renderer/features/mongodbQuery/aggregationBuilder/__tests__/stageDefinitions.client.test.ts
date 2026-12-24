import {
  getStageDefinition,
  meetsMinVersion,
  QUICK_START_TEMPLATES,
  STAGE_CATEGORIES,
  STAGE_DEFINITIONS
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';
import { describe, expect, it } from 'vitest';

describe('STAGE_DEFINITIONS', () => {
  const commonStages = [
    '$match',
    '$group',
    '$sort',
    '$project',
    '$lookup',
    '$unwind',
    '$limit',
    '$skip',
    '$out',
    '$merge'
  ];

  it.each(commonStages)('includes %s', (op) => {
    const found = STAGE_DEFINITIONS.find((s) => s.operator === op);
    expect(found).toBeDefined();
  });

  it('every definition has operator, description, and template', () => {
    for (const def of STAGE_DEFINITIONS) {
      expect(def.operator).toBeTruthy();
      expect(def.description).toBeTruthy();
      expect(def.template).toBeDefined();
    }
  });

  it('every definition has a valid category', () => {
    const validCategories = Object.keys(STAGE_CATEGORIES);
    for (const def of STAGE_DEFINITIONS) {
      expect(validCategories).toContain(def.category);
    }
  });

  it('every operator starts with $', () => {
    for (const def of STAGE_DEFINITIONS) {
      expect(def.operator.startsWith('$')).toBe(true);
    }
  });

  it('has no duplicate operators', () => {
    const operators = STAGE_DEFINITIONS.map((s) => s.operator);
    expect(new Set(operators).size).toBe(operators.length);
  });
});

describe('getStageDefinition', () => {
  it('returns the correct definition for $match', () => {
    const def = getStageDefinition('$match');
    expect(def).toBeDefined();
    expect(def!.operator).toBe('$match');
    expect(def!.category).toBe('filter');
  });

  it('returns the correct definition for $group', () => {
    const def = getStageDefinition('$group');
    expect(def).toBeDefined();
    expect(def!.operator).toBe('$group');
    expect(def!.category).toBe('group');
  });

  it('returns undefined for an unknown operator', () => {
    expect(getStageDefinition('$nonExistentStage')).toBeUndefined();
  });

  it('returns undefined for an empty string', () => {
    expect(getStageDefinition('')).toBeUndefined();
  });
});

describe('STAGE_CATEGORIES', () => {
  it('contains all expected categories', () => {
    expect(STAGE_CATEGORIES).toHaveProperty('filter');
    expect(STAGE_CATEGORIES).toHaveProperty('transform');
    expect(STAGE_CATEGORIES).toHaveProperty('group');
    expect(STAGE_CATEGORIES).toHaveProperty('join');
    expect(STAGE_CATEGORIES).toHaveProperty('output');
    expect(STAGE_CATEGORIES).toHaveProperty('other');
  });

  it('every category has a label and no colour', () => {
    for (const cat of Object.values(STAGE_CATEGORIES)) {
      expect(cat.label).toBeTruthy();
      expect(cat).not.toHaveProperty('color');
    }
  });
});

describe('QUICK_START_TEMPLATES', () => {
  it('has at least one template', () => {
    expect(QUICK_START_TEMPLATES.length).toBeGreaterThan(0);
  });

  it('every template has label, description, and non-empty stages', () => {
    for (const tpl of QUICK_START_TEMPLATES) {
      expect(tpl.label).toBeTruthy();
      expect(tpl.description).toBeTruthy();
      expect(tpl.stages.length).toBeGreaterThan(0);
    }
  });

  it('every stage in every template references a valid operator', () => {
    const knownOperators = new Set(STAGE_DEFINITIONS.map((s) => s.operator));
    for (const tpl of QUICK_START_TEMPLATES) {
      for (const stage of tpl.stages) {
        expect(knownOperators.has(stage.operator)).toBe(true);
      }
    }
  });

  it('every stage in every template has a non-empty body', () => {
    for (const tpl of QUICK_START_TEMPLATES) {
      for (const stage of tpl.stages) {
        expect(stage.body).toBeTruthy();
      }
    }
  });
});

describe('meetsMinVersion', () => {
  it('returns true when current exceeds required (6.0.0 >= 5.0)', () => {
    expect(meetsMinVersion('6.0.0', '5.0')).toBe(true);
  });

  it('returns false when current is below required (4.4.0 < 5.0)', () => {
    expect(meetsMinVersion('4.4.0', '5.0')).toBe(false);
  });

  it('returns true when versions are equal', () => {
    expect(meetsMinVersion('5.0.0', '5.0')).toBe(true);
  });

  it('returns true when current is a patch ahead', () => {
    expect(meetsMinVersion('5.0.1', '5.0')).toBe(true);
  });

  it('returns true when current minor is ahead', () => {
    expect(meetsMinVersion('5.1.0', '5.0')).toBe(true);
  });

  it('returns false when current minor is behind', () => {
    expect(meetsMinVersion('4.2.0', '4.4')).toBe(false);
  });

  it('handles equal full semver versions', () => {
    expect(meetsMinVersion('4.4.0', '4.4.0')).toBe(true);
  });

  it('handles single-segment versions', () => {
    expect(meetsMinVersion('6', '5')).toBe(true);
    expect(meetsMinVersion('4', '5')).toBe(false);
    expect(meetsMinVersion('5', '5')).toBe(true);
  });
});
