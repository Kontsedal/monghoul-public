import { chordsEqual, parseChord } from '@renderer/keybindings/chord';
import {
  COMMAND_CATEGORIES,
  COMMAND_MAP,
  COMMANDS,
  dropOrphanOverrides,
  isCustomized,
  overridesChange,
  resolveKeys,
  whenList,
  whenOverlap
} from '@renderer/keybindings/commands';
import { describe, expect, it } from 'vitest';

describe('COMMANDS catalog', () => {
  it('has unique command ids', () => {
    const ids = COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('assigns every command a known category', () => {
    for (const c of COMMANDS) {
      expect(COMMAND_CATEGORIES, c.id).toContain(c.category);
    }
  });

  it('gives every command at least one parseable default chord', () => {
    // Review pending changes, Export results and the four log commands are unbound by default.
    const unbound = new Set([
      'query.reviewChanges',
      'sidebar.refreshAll',
      'result.export',
      'logs.open',
      'logs.forConnection',
      'logs.attemptsForConnection',
      'logs.failedAttempts'
    ]);
    for (const c of COMMANDS) {
      if (unbound.has(c.id)) {
        expect(c.defaultKeys, c.id).toEqual([]);
        continue;
      }
      expect(c.defaultKeys.length, c.id).toBeGreaterThan(0);
      for (const k of c.defaultKeys) {
        expect(parseChord(k, true).key, `${c.id} -> ${k}`).not.toBe('');
      }
    }
  });

  it('has conflict-free default bindings within overlapping contexts (mac & win)', () => {
    for (const mac of [true, false]) {
      for (let i = 0; i < COMMANDS.length; i++) {
        for (let j = i + 1; j < COMMANDS.length; j++) {
          const a = COMMANDS[i]!;
          const b = COMMANDS[j]!;
          if (!whenOverlap(whenList(a), whenList(b))) continue;
          for (const ka of a.defaultKeys) {
            for (const kb of b.defaultKeys) {
              expect(
                chordsEqual(parseChord(ka, mac), parseChord(kb, mac)),
                `${a.id} (${ka}) vs ${b.id} (${kb}) on ${mac ? 'mac' : 'win'}`
              ).toBe(false);
            }
          }
        }
      }
    }
  });

  it('lets sidebar and table search share ⌘F because their contexts never overlap', () => {
    const sidebar = COMMAND_MAP['sidebar.focusSearch'];
    const table = COMMAND_MAP['result.search'];
    expect(sidebar.defaultKeys).toEqual(table.defaultKeys);
    expect(whenOverlap(whenList(sidebar), whenList(table))).toBe(false);
  });

  it('lets the palette’s keys share chords with the rest, because the palette overlaps nothing else', () => {
    const secondary = COMMAND_MAP['palette.row.secondary'];
    const run = COMMAND_MAP['query.execute'];
    expect(run.defaultKeys).toContain(secondary.defaultKeys[0]);
    expect(whenOverlap(whenList(secondary), whenList(run))).toBe(false);
    expect(whenOverlap(['palette'], ['table'])).toBe(false);
    expect(whenOverlap(['palette'], ['palette'])).toBe(true);
    expect(whenOverlap(['global'], ['table'])).toBe(true);
  });

  it('lets a SQL draft run, clone and save a favorite with the query tab keys', () => {
    for (const id of ['query.execute', 'tab.clone', 'favorite.save'] as const) {
      expect(COMMAND_MAP[id].tabTypes, id).toContain('provider-query');
    }
  });

  it('excludes the stage editor from the global execute-query command', () => {
    expect(COMMAND_MAP['query.execute'].notWhen).toContain('stageEditor');
  });
});

describe('override helpers', () => {
  it('resolveKeys returns defaults, custom keys, or empty when unbound', () => {
    expect(resolveKeys({}, 'tab.close')).toEqual(['mod+KeyW']);
    expect(resolveKeys({ 'tab.close': ['mod+shift+KeyW'] }, 'tab.close')).toEqual([
      'mod+shift+KeyW'
    ]);
    expect(resolveKeys({ 'tab.close': null }, 'tab.close')).toEqual([]);
  });

  it('isCustomized reflects explicit overrides only', () => {
    expect(isCustomized({}, 'tab.close')).toBe(false);
    expect(isCustomized({ 'tab.close': ['mod+KeyW'] }, 'tab.close')).toBe(true);
    expect(isCustomized({ 'tab.close': null }, 'tab.close')).toBe(true);
  });

  it('dropOrphanOverrides strips ids that no longer exist', () => {
    const cleaned = dropOrphanOverrides({
      'tab.close': ['mod+KeyW'],
      'removed.command': ['mod+KeyZ']
    });
    expect(cleaned).toEqual({ 'tab.close': ['mod+KeyW'] });
  });

  it('overridesChange names only the commands that changed', () => {
    expect(
      overridesChange(
        { 'tab.close': ['mod+KeyJ'], 'tab.next': null, 'result.search': ['mod+KeyF'] },
        { 'tab.close': ['mod+KeyJ'], 'tab.next': ['alt+KeyY'], 'query.execute': null }
      )
    ).toEqual({
      set: { 'tab.next': ['alt+KeyY'], 'query.execute': null },
      remove: ['result.search']
    });
    expect(overridesChange({ 'tab.close': null }, { 'tab.close': null })).toEqual({
      set: {},
      remove: []
    });
    expect(overridesChange({ 'tab.close': ['a'] }, { 'tab.close': ['a', 'b'] }).set).toEqual({
      'tab.close': ['a', 'b']
    });
  });
});
