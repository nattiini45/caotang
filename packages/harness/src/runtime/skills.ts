/**
 * The skills one harness offers (extensibility.md §10, extensions.md §5): the project's, then the extensions', the clashes between them,
 * the model's catalog, the two skill ports, and the check that lets a resumed run keep the skills it had loaded.
 */

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import { isOffered, skillCatalog, type SkillCatalog, type SkillState } from '@caotang/skills';
import type { ProjectState } from '@caotang/store';

import { refusal } from '../errors.js';
import { TOOL_METADATA, capOf } from '../metadata.js';
import { fitsCap } from '../tokens.js';
import {
  isWriterInvocable,
  skillLoadData,
  skillLoadPort,
  skillReadPort,
  skillResourcePaths,
  skillStatesOf,
  type LoadedSkill,
  type SkillLoads,
  type SkillsOption,
  type WriterSkill,
} from '../tools/skills.js';
import type { PortToolName, ToolPort } from '../types.js';

export interface SkillClash {
  readonly name: string;
  readonly extension: string;
}

export interface SkillRoster {
  states(): readonly SkillState[];
  /** The clashes the last `states()` found. */
  clashes(): readonly SkillClash[];
  catalog(): SkillCatalog | undefined;
  /** `skill.load` and `skill.read`, wired only where the app says how to find the writer's review of a skill. */
  ports(loads: SkillLoads, loadTools: (turnId: string, names: readonly string[]) => void): Partial<Record<PortToolName, ToolPort>>;
  /** Runs `load` with the writer's own pick of a skill in force, so `skill.load` answers for that skill alone. */
  withWriter<T>(selection: WriterSkill, load: () => T): T;
  /** Re-loads a resumed run's skills, when each still matches the snapshot it was approved as. */
  restore(turnId: string, snapshots: readonly LoadedSkill[], loads: SkillLoads, loadTools: (turnId: string, names: readonly string[]) => void): Result<void, CommandError>;
}

const SKILL_LOAD_CAP = capOf('skill.load');

export function createSkillRoster(state: ProjectState, source: SkillsOption | undefined, externalNames: () => readonly string[]): SkillRoster {
  let clashList: readonly SkillClash[] = [];
  let writer: WriterSkill | undefined;
  const knownTools = (): ReadonlySet<string> => new Set([...TOOL_METADATA.filter((tool) => tool.name !== 'agent.plan').map((tool) => tool.name), ...externalNames()]);

  /**
   * The project's skills first, then the extensions'. A name already taken is a clash: the first holder (the project's skill, or the
   * earlier extension in install order) is offered, and the clash is reported through `clashes` — never silently resolved, never both.
   */
  const states = (): readonly SkillState[] => {
    if (source === undefined) return [];
    const merged = [...skillStatesOf(state, source)];
    const taken = new Set(merged.map((entry) => entry.skill.frontMatter.name));
    const clashes: SkillClash[] = [];
    for (const entry of source.extensions?.() ?? []) {
      const name = entry.skill.frontMatter.name;
      if (taken.has(name)) {
        clashes.push({ name, extension: entry.extensionName ?? '' });
      } else {
        taken.add(name);
        merged.push(entry);
      }
    }
    clashList = clashes;
    return merged;
  };

  return {
    states,
    clashes: () => [...clashList],
    catalog: () => {
      const catalog = source === undefined ? undefined : skillCatalog(states());
      return catalog === undefined || catalog.text === '' ? undefined : catalog;
    },
    ports: (loads, loadTools) => source === undefined ? {} : {
      'skill.load': (params, context) => skillLoadPort(states, loads, SKILL_LOAD_CAP, knownTools, (turnId) => loadTools(turnId, ['skill.read']), writer)(params, context),
      'skill.read': skillReadPort(states, loads, capOf('skill.read')),
    },
    withWriter: (selection, load) => {
      writer = selection;
      try {
        return load();
      } finally {
        writer = undefined;
      }
    },
    restore: (turnId, snapshots, loads, loadTools) => {
      const current = states();
      const known = knownTools();
      const found = snapshots.map((snapshot) => current.find((candidate) => candidate.skill.frontMatter.name === snapshot.name && candidate.skill.pin === snapshot.pin && (snapshot.origin === 'writer' ? isWriterInvocable(candidate) : snapshot.origin === undefined && isOffered(candidate) && candidate.skill.body.trim() === snapshot.body)));
      for (const [index, snapshot] of snapshots.entries()) {
        const skill = found[index]?.skill;
        const declared = skill?.frontMatter['allowed-tools']?.split(/\s+/u).filter(Boolean);
        const unknown = declared?.filter((name) => !known.has(name)) ?? [];
        if (skill === undefined || (declared !== undefined && (snapshot.allowedTools === undefined || snapshot.allowedTools.some((name) => !declared.includes(name)))) || (snapshot.origin === 'writer' && !fitsCap(skillLoadData({ ...skill, body: snapshot.body }, snapshot.allowedTools, unknown), SKILL_LOAD_CAP))) {
          return err(refusal('permission-denied', 'The run’s loaded skills no longer match their approved snapshots, so it was not resumed.', { correctiveHint: 'discard the log and send the request again after reviewing the skills' }));
        }
      }
      for (const snapshot of snapshots) loads.add(turnId, snapshot);
      if (snapshots.length > 0) {
        const reads = found.some((candidate) => candidate !== undefined && skillResourcePaths(candidate.skill).length > 0);
        loadTools(turnId, reads ? ['skill.load', 'skill.read'] : ['skill.load']);
      }
      return ok(undefined);
    },
  };
}
