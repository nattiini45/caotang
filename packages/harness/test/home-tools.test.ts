/** The no-project home surface: host-only rows listed only when the host joins them, and every project row filtered out. */

import { ok, type Result, type ToolValue } from '@caotang/bus';
import { describe, expect, it } from 'vitest';

import { HOME_SURFACE, homeToolEntries } from '../src/tools/home.js';
import { callId, makeHarness, makeState } from './fixtures.js';

const reply = async (): Promise<Result<ToolValue, never>> => ok({ data: { query: 'create a project', answers: [] }, summary: 'done', affected: [] });

function homeHarness() {
  return makeHarness({
    additionalEntries: homeToolEntries(),
    onlyTools: HOME_SURFACE,
    asyncPorts: {
      'help.search': reply,
      'setup.openProviderSettings': reply,
      'setup.testProvider': reply,
      'setup.createProject': reply,
      'setup.openImport': reply,
    },
  });
}

describe('the home harness surface', () => {
  it('lists the plan protocol and the five host-only rows, and no project tool', () => {
    expect(homeHarness().tools().map((tool) => tool.name)).toEqual([...HOME_SURFACE]);
    expect(homeHarness().tools().some((tool) => tool.name === 'doc.read')).toBe(false);
  });

  it('marks the host-only async ports wired and async, and keeps agent.plan a protocol row', () => {
    const rows = homeHarness().tools();
    expect(rows.find((tool) => tool.name === 'agent.plan')).toMatchObject({ callable: false, wired: false, async: false });
    for (const tool of rows.filter((row) => row.name !== 'agent.plan')) expect(tool).toMatchObject({ callable: true, wired: true, async: true });
  });

  it('does not infer first-load rows from the filter: without additional entries the home rows stay absent', () => {
    const harness = makeHarness({ state: makeState(), onlyTools: HOME_SURFACE });
    expect(harness.tools().map((tool) => tool.name)).toEqual(['agent.plan']);
  });

  it('refuses a project tool by name even when the model invents it', () => {
    const outcome = homeHarness().call(
      { name: 'doc.read', callId: callId('home-project-tool'), params: { doc: 'anything' } },
      { turnId: 'turn-home', permission: { confirmed: true } },
    );
    expect(outcome.ok).toBe(false);
  });

  it('runs a wired host action through callAsync under a turn', async () => {
    const outcome = await homeHarness().callAsync(
      { name: 'help.search', callId: callId('home'), params: { query: 'create a project' } },
      { turnId: 'turn-home', permission: { confirmed: true } },
    );
    expect(outcome.ok).toBe(true);
  });
});
