/**
 * The scenario suites' shared test registration: each eval scenario is one test that fails with every expectation the run
 * did not meet. The eval suites that hold a scenario list register them through this helper instead of repeating the loop.
 */

import { expect, it } from 'vitest';
import { evaluate, type Scenario } from '../../src/agent/eval.js';

export function scenarioTests(scenarios: readonly Scenario[]): void {
  for (const scenario of scenarios) {
    it(scenario.name, async () => {
      const result = await evaluate(scenario);
      expect(result.failures).toEqual([]);
    });
  }
}
