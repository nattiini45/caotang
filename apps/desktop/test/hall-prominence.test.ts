/**
 * The hall's reach into the shells (halls.md §6, lane C): order only, read from the live definition, and the project's own words for a
 * codex type that never change the stored type.
 */

import { describe, expect, it } from 'vitest';

import { NEW_KINDS, newGroups, orderNewKinds } from '../src/app/new-menu.js';
import { groupByType, typeLabel } from '../src/app/codex-model.js';
import { ORNAMENT_VIEWS, orderViews } from '../src/components/shell/modern/views.js';
import type { CodexEntry } from '@caotang/store';

function entry(id: string, name: string, type: string): CodexEntry {
  return {
    id,
    name,
    aliases: [],
    type,
    description: '',
    includePolicy: 'detected',
    caseSensitive: false,
    exclude: [],
    attachments: [],
    keywords: [],
    origin: 'manual',
    sources: [],
  };
}

describe('a hall orders the New kinds', () => {
  it('puts its own kinds first and keeps every one', () => {
    const ordered = newGroups(['chapter', 'scene']).flatMap((group) => group.entries.map((e) => e.kind));
    expect(ordered.slice(0, 2)).toEqual(['chapter', 'scene']);
    expect(new Set(ordered)).toEqual(new Set(NEW_KINDS));
    expect(ordered).toHaveLength(NEW_KINDS.length);
  });

  it('ignores a kind it does not know and keeps the base order for the rest', () => {
    const ordered = orderNewKinds(['comic', 'novella']);
    expect(ordered).toHaveLength(NEW_KINDS.length);
    expect(ordered[0]).toBe('comic');
    expect(ordered.slice(1)).toEqual(NEW_KINDS.filter((kind) => kind !== 'comic'));
  });

  it('keeps the base order when there is no hall', () => {
    expect(newGroups().flatMap((group) => group.entries.map((e) => e.kind))).toEqual([...NEW_KINDS]);
  });
});

describe('a hall orders the views', () => {
  it('moves its views up and drops none', () => {
    const ordered = orderViews(['codex', 'write']);
    expect(ordered.slice(0, 2)).toEqual(['codex', 'write']);
    expect(new Set(ordered)).toEqual(new Set(ORNAMENT_VIEWS));
  });

  it('keeps the base order with no hall', () => {
    expect(orderViews()).toEqual([...ORNAMENT_VIEWS]);
  });
});

describe('the project\'s words for a codex type', () => {
  it('shows the hall label where it set one and the type\'s own name otherwise', () => {
    expect(typeLabel('subplot', { subplot: 'Argument' })).toBe('Argument');
    expect(typeLabel('location', { subplot: 'Argument' })).toBe('Location');
    expect(typeLabel('source')).toBe('Source');
  });

  it('groups by the stored type and labels the group, never rewriting the entry', () => {
    const entries = [entry('c_1', 'Lessor', 'character'), entry('c_2', 'A claim', 'subplot')];
    const groups = groupByType(entries, 'en', { character: 'Party', subplot: 'Argument' });
    expect(groups.map((group) => [group.type, group.label])).toEqual([
      ['character', 'Party'],
      ['subplot', 'Argument'],
    ]);
    expect(entries.map((e) => e.type)).toEqual(['character', 'subplot']);
  });
});
