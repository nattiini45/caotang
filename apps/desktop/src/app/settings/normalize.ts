/**
 * Settings as they load from storage or are patched in: unknown keys are ignored, a wrong type or an out-of-range number
 * takes its default, and nothing throws; the result is always a complete settings record. This module reads the agent,
 * coherence, hall-answer, MCP, language, target and whole-record slices; the context slice is in context.ts and the role
 * routing in roles.ts. Part of the settings model (settings.ts).
 */
import { DETERMINISTIC_CHECK_IDS, MAX_FINDINGS_CAP, MAX_FINDINGS_DEFAULT, type DeterministicCheckId } from '@caotang/coherence';
import { isPermissionMode } from '@caotang/harness';
import { clamp, isRecord } from '@caotang/ids';
import { DEFAULT_RETENTION, parseRules, resolveRetentionConfig } from '@caotang/store';
import { loadMcpSettings } from '@caotang/mcp-client';
import { readMcpHooks } from '../mcp-hooks.js';
import { readModelHooks } from '../model-hooks.js';
import { clampInteger, recordOf } from './coerce.js';
import { normalizeContext } from './context.js';
import {
  AGENT_BUDGET_RANGES,
  CHECKPOINT_CAP_MAX,
  CHECKPOINT_DAYS_MAX,
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_COHERENCE_SETTINGS,
  DEBOUNCE_MAX_MS,
  DEBOUNCE_MIN_MS,
  DEFAULT_DEBOUNCE_MS,
  REVIEW_SCOPES,
  TARGET_MAX_WORDS,
  type AgentBudgetSettings,
  type AgentSettings,
  type AppSettings,
  type HallCheckAnswers,
  type ReviewScope,
} from './model.js';
import { normalizeRoleSettings } from './roles.js';

/** The agent slice as it loads, field by field: a wrong type or an out-of-range limit takes its default, and `auto` is never the mode of a locked slice. */
export function normalizeAgent(raw: unknown): AgentSettings {
  const source = recordOf(raw);
  const lockAuto = source['lockAuto'] === true;
  const stored = isPermissionMode(source['defaultMode']) ? source['defaultMode'] : DEFAULT_AGENT_SETTINGS.defaultMode;
  const budget = recordOf(source['budget']);
  const limits: { -readonly [K in keyof AgentBudgetSettings]: AgentBudgetSettings[K] } = {};
  for (const key of Object.keys(AGENT_BUDGET_RANGES) as (keyof typeof AGENT_BUDGET_RANGES)[]) {
    const [min, max] = AGENT_BUDGET_RANGES[key];
    const value = budget[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) limits[key] = value;
  }
  const cost = budget['maxCostUsd'];
  if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0 && cost <= 1_000_000) limits.maxCostUsd = cost;
  return {
    loadEveryTool: source['loadEveryTool'] === true,
    keepTraces: source['keepTraces'] !== false,
    reviewDrafts: source['reviewDrafts'] === true,
    autoReviseDrafts: source['autoReviseDrafts'] === true,
    defaultMode: stored === 'auto' && lockAuto ? 'ask' : stored,
    lockAuto,
    budget: limits,
    // A rule that cannot be read is dropped, field by field like the rest; the Settings list shows what is kept.
    rules: parseRules(source['rules'], { toolOnly: true, trustedSettings: true }).rules,
  };
}

/** The hall check answers a stored record holds: check ids this build has, and `null` kept as "not now". */
export function hallCheckAnswersOf(value: unknown): HallCheckAnswers {
  if (!isRecord(value)) return {};
  const answers: [string, readonly DeterministicCheckId[] | null][] = [];
  for (const [projectId, answer] of Object.entries(value)) {
    if (projectId === '' || projectId.length > 128) continue;
    if (answer === null) {
      answers.push([projectId, null]);
      continue;
    }
    if (!Array.isArray(answer)) continue;
    const named = new Set(answer.filter((id): id is string => typeof id === 'string'));
    answers.push([projectId, DETERMINISTIC_CHECK_IDS.filter((id) => named.has(id))]);
  }
  return Object.fromEntries(answers);
}

/**
 * The checks a stored list names, in registry order, with unknown and repeated names dropped. Absent (or not a list) reads
 * as every check, so a record written before the section existed runs what it always ran.
 */
export function enabledChecksOf(value: unknown): readonly DeterministicCheckId[] {
  if (!Array.isArray(value)) return DEFAULT_COHERENCE_SETTINGS.enabledChecks;
  const named = new Set(value.filter((id): id is string => typeof id === 'string'));
  return DETERMINISTIC_CHECK_IDS.filter((id) => named.has(id));
}

/** The review scope a stored value names, or the default when it names none. */
export function reviewScopeOf(value: unknown): ReviewScope {
  return (REVIEW_SCOPES as readonly unknown[]).includes(value) ? (value as ReviewScope) : DEFAULT_COHERENCE_SETTINGS.defaultReviewScope;
}

/**
 * The MCP slice's load warnings for a stored record: one named line per entry the loader dropped. The settings themselves
 * are loaded by {@link normalizeSettings}; this is what the start-up says about them, so nothing is dropped in silence.
 */
export function mcpLoadWarnings(raw: unknown, now: string = new Date().toISOString()): readonly string[] {
  const source = recordOf(raw);
  return loadMcpSettings(source['mcp'], now).warnings;
}

/**
 * The interface-language preference as it loads. `'system'` stays; a language tag is kept in its
 * canonical case and ordering; anything that is not a tag reads as `'system'`, so a hand-edited
 * record cannot make the app ask `Intl` for nonsense. A canonical tag this build does not ship is
 * left intact: the runtime falls back on load and says so, and a later build that ships it can use it.
 */
export function normalizeInterfaceLanguage(value: unknown): string {
  if (typeof value !== 'string') return 'system';
  const text = value.trim();
  if (text === 'system' || text === '') return 'system';
  try {
    return Intl.getCanonicalLocales(text)[0] ?? 'system';
  } catch {
    return 'system';
  }
}

/** The daily target: a whole number of words from 0 to the maximum, with 0 read as no target. */
export function targetOf(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const whole = clamp(Math.round(value), 0, TARGET_MAX_WORDS);
  return whole === 0 ? undefined : whole;
}

/**
 * Settings as they load from storage or are patched in: unknown keys are ignored, a wrong type or an out-of-range number
 * takes its default, and nothing throws. The result is always a complete `AppSettings`.
 */
export function normalizeSettings(raw: unknown): AppSettings {
  const source = recordOf(raw);
  const provider = recordOf(source['provider']);
  const editor = recordOf(source['editor']);
  const session = recordOf(source['session']);
  const retention = recordOf(source['retention']);
  const agentSessions = recordOf(source['agentSessions']);
  const firstRun = recordOf(source['firstRun']);
  const samples = Array.isArray(source['sampleProjectIds']) ? source['sampleProjectIds'] : [];

  const cap = clampInteger(retention['checkpointCap'], 1, CHECKPOINT_CAP_MAX, DEFAULT_RETENTION.checkpointCap);
  const days = clampInteger(retention['checkpointDays'], 1, CHECKPOINT_DAYS_MAX, DEFAULT_RETENTION.checkpointDays);
  const target = targetOf(session['dailyTargetWords']);
  const coherence = recordOf(source['coherence']);
  const roles = normalizeRoleSettings(provider['roles']);

  return {
    interfaceLanguage: normalizeInterfaceLanguage(source['interfaceLanguage']),
    closeToTray: source['closeToTray'] === true,
    provider: {
      activeProfileId: typeof provider['activeProfileId'] === 'string' ? provider['activeProfileId'] : null,
      ...(roles === undefined ? {} : { roles }),
    },
    editor: {
      autosaveDebounceMs: clampInteger(editor['autosaveDebounceMs'], DEBOUNCE_MIN_MS, DEBOUNCE_MAX_MS, DEFAULT_DEBOUNCE_MS),
      focusModeHideRails: typeof editor['focusModeHideRails'] === 'boolean' ? editor['focusModeHideRails'] : true,
      agentEditMode: editor['agentEditMode'] === 'suggestions' ? 'suggestions' : 'ghost',
    },
    session: target === undefined ? {} : { dailyTargetWords: target },
    retention: resolveRetentionConfig({ checkpointCap: cap, checkpointDays: days }),
    agentSessions: { days: clampInteger(agentSessions['days'], 1, CHECKPOINT_DAYS_MAX, 30), count: clampInteger(agentSessions['count'], 1, CHECKPOINT_CAP_MAX, 50) },
    firstRun: { dismissed: firstRun['dismissed'] === true },
    sampleProjectIds: samples.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 50),
    mcp: loadMcpSettings(source['mcp'], new Date().toISOString()).settings,
    mcpHooks: readMcpHooks(source['mcpHooks']),
    modelHooks: readModelHooks(source['modelHooks']),
    hallCheckAnswers: hallCheckAnswersOf(source['hallCheckAnswers']),
    coherence: {
      enabledChecks: enabledChecksOf(coherence['enabledChecks']),
      defaultReviewScope: reviewScopeOf(coherence['defaultReviewScope']),
      maxFindings: clampInteger(coherence['maxFindings'], 1, MAX_FINDINGS_CAP, MAX_FINDINGS_DEFAULT),
    },
    context: normalizeContext(source['context']),
    agent: normalizeAgent(source['agent']),
  };
}
