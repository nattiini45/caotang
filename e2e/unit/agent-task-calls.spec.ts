import { demoProviders, standInDomEvents } from './agent-rig.js';
import { expect, sessionFor, test } from './fixtures.js';

import { DEMO_INTENTS } from '../../packages/gateway/src/mock/index.js';

import { AgentController } from '../../apps/desktop/src/app/agent.js';
import { sampleProjectState } from '../../apps/desktop/src/app/demo.js';
import { DEFAULT_AGENT_SETTINGS, type AgentSettings } from '../../apps/desktop/src/app/settings.js';

/**
 * A recurring task's model-call cap through the app's controller, headless on the demo provider (agent-harness §14): the cap can only
 * lower the limit the writer set in Settings › Agent, so a tasks.json never lets a run make more calls than the writer allowed.
 */

standInDomEvents();

/** A plan-only turn on the demo provider, under a Settings limit (or none) and the cap a recurring task passes. */
async function plannedUnder(settingsCalls: number | undefined, taskCalls: number) {
  const session = await sessionFor(sampleProjectState());
  const settings: AgentSettings = { ...DEFAULT_AGENT_SETTINGS, budget: settingsCalls === undefined ? {} : { maxModelCalls: settingsCalls } };
  const controller = new AgentController(session, await demoProviders(), () => ({}), () => false, {}, () => settings);
  controller.setMode('plan-only');
  const report = await controller.submit(DEMO_INTENTS.fillSynopses, { demo: true, maxModelCalls: taskCalls });
  await session.close();
  return report;
}

for (const [title, settingsCalls, taskCalls] of [
  ['a task’s call cap of 100 does not raise a Settings limit of 1: the turn stops at one call', 1, 100],
  ['a task’s cap below the Settings limit lowers it: Settings 5 and a task cap of 1 stop at one call', 5, 1],
] as const) {
  test(title, async () => {
    const report = await plannedUnder(settingsCalls, taskCalls);
    expect(report?.status).toBe('failed');
    expect(report?.modelCalls).toBe(1);
  });
}

test('with no Settings limit the task’s own cap applies, and a cap the turn does not reach changes nothing', async () => {
  const capped = await plannedUnder(undefined, 1);
  expect(capped?.status).toBe('failed');
  expect(capped?.modelCalls).toBe(1);
  const roomy = await plannedUnder(undefined, 3);
  expect(roomy?.status).toBe('replied');
  expect(roomy?.modelCalls).toBe(2);
});
