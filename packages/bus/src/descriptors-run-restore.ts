import type { ProjectRestoreRunParams } from './command.js';
import { defineCommand, invalid, requireNonBlankString } from './params.js';
import { ok } from './result.js';

export const projectRestoreRun = defineCommand<ProjectRestoreRunParams>('project.restoreRun', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  params: ['runId'],
  validate: (p) => {
    const runId = requireNonBlankString(p, 'runId', { maxChars: 160 });
    if (!runId.ok) return runId;
    if (!/^[A-Za-z0-9_-]+$/u.test(runId.value)) return invalid('the run id is not a local run id', 'choose a run from this project', 'runId');
    return ok({ runId: runId.value });
  },
});
