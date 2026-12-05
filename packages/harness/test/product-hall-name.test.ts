/**
 * The hall's own name reaches the agent through the one factory every host builds with ([halls.md §7.4](../../../docs/architecture/halls.md)).
 *
 * `hall.describe` and the overview's hall line render from the project's live state, and the only thing they cannot read there is what the
 * hall is *called* in the writer's language: that lives in a definition the app fetches and the harness never carries. So the host passes a
 * name in, and this holds the seam that carries it — `createProductHarness`, the factory the desktop, the SDK and the MCP server all use —
 * rather than the option existing and nothing forwarding it, which is a name that never arrives.
 */
import { describe, expect, it } from 'vitest';

import { createEmptyManifest, createProjectState, type ProjectState } from '@caotang/store';

import { createProductHarness } from '../src/product.js';
import { run } from './fixtures.js';

const NOW = new Date('2026-12-05T09:00:00.000Z');

function project(): ProjectState {
  const state = createProjectState(createEmptyManifest('A Thesis', NOW, { uuid: () => '5b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d', locale: 'en' }));
  state.manifest.hall = { id: 'study', version: 1, starter: 'thesis' };
  return state;
}

function description(state: ProjectState, hallName?: (id: string) => { id: string; name: string } | undefined): string {
  const harness = createProductHarness({ state, ports: 'agent', ...(hallName === undefined ? {} : { hallName }) });
  return JSON.stringify(run(harness, 'hall.describe', {}, { permission: { confirmed: true } }));
}

describe('the hall name a host passes in', () => {
  it('reaches hall.describe through the product factory, so the briefing says the writer’s word and not the id', () => {
    expect(description(project(), (id) => ({ id, name: 'Studierstube' }))).toContain('Studierstube');
  });

  it('falls back to the id when the host passes no name, which is the state before a definition has loaded', () => {
    const text = description(project());
    expect(text).toContain('study');
    expect(text).not.toContain('Studierstube');
  });
});
