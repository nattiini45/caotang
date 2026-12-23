/**
 * The app settings' shapes, defaults, ranges and fixed tables (ui-modules §5.1, §5.2): the slices a settings record holds,
 * the ranges and caps its readers clamp to, the default record and the patch shape. Pure types and constants, no reading
 * here: `normalize.ts` loads a stored record, `context.ts` handles the context budgets, `roles.ts` the role routing and
 * `patch.ts` applies a patch. Re-exported by settings.ts.
 */
import { DETERMINISTIC_CHECK_IDS, MAX_FINDINGS_DEFAULT, type DeterministicCheckId } from '@caotang/coherence';
import type { StepClass, TaskRole, ThinkingLevel } from '@caotang/gateway';
import type { PermissionMode } from '@caotang/harness';
import { DEFAULT_RETENTION, type PermissionRule, type RetentionConfig } from '@caotang/store';
import { EMPTY_MCP_SETTINGS, type McpSettings } from '@caotang/mcp-client';
import type { McpHooksByProject } from '../mcp-hooks.js';
import type { ModelHooksByProject } from '../model-hooks.js';

/** The scopes a review or a scan can start with (coherence.md §6.2): one document, what changed since the last pass, the whole manuscript. */
export const REVIEW_SCOPES = ['doc', 'changed', 'full'] as const;
export type ReviewScope = (typeof REVIEW_SCOPES)[number];

/**
 * The Coherence slice (ui-modules §5.2): which deterministic checks run, the scope the Findings tab starts with, and the cap on
 * findings one review may add. App-level, never a project file: a writer's choices about their checks belong to them, not to
 * the book (the same reason the MCP slice is here).
 */
export interface CoherenceSettings {
  /** The checks a scan runs, in registry order. Absent from storage reads as every check; an explicit empty list runs none. */
  readonly enabledChecks: readonly DeterministicCheckId[];
  readonly defaultReviewScope: ReviewScope;
  /** The most findings one review run may add (coherence.md §7 tool 16). */
  readonly maxFindings: number;
}

export const DEFAULT_COHERENCE_SETTINGS: CoherenceSettings = Object.freeze({
  enabledChecks: Object.freeze([...DETERMINISTIC_CHECK_IDS]) as readonly DeterministicCheckId[],
  defaultReviewScope: 'full',
  maxFindings: MAX_FINDINGS_DEFAULT,
});

/** The autosave debounce the writer may choose (ui-modules §5.2: 100–5000 ms). The spec's own default is 800. */
export const DEBOUNCE_MIN_MS = 100;
export const DEBOUNCE_MAX_MS = 5000;
export const DEFAULT_DEBOUNCE_MS = 800;

/** The daily session target's range (goals-progress §2.1: clamp 0–100,000; zero is "no target"). */
export const TARGET_MAX_WORDS = 100_000;

/** The checkpoint limits the Data section lets a writer change. A value outside them loads to the default. */
export const CHECKPOINT_CAP_MAX = 10_000;
export const CHECKPOINT_DAYS_MAX = 3650;

/**
 * The context budgets the Context section lets a writer change (context-assembly §3, ui-modules §5.1). The total is the prompt's
 * whole budget in tokens, and each layer budget is one layer's own cap. A value outside its range is clamped into it.
 */
export const CONTEXT_TOTAL_MIN = 4_000;
export const CONTEXT_TOTAL_MAX = 200_000;
export const CONTEXT_LAYER_MIN = 200;
export const CONTEXT_LAYER_MAX = 50_000;

/**
 * Every layer with a budget of its own, in the stack's order (context-assembly §2): the writer's instructions (LI), the project summary
 * (L1), the codex (L2), the structure around the focus (L3), the story so far (L4), the focus text (L5) and the recent turns (L6). L0 and
 * L7 have no cap, so they are not here.
 */
export const CONTEXT_LAYERS = ['LI', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;
export type ContextLayerId = (typeof CONTEXT_LAYERS)[number];

export interface ContextSettings {
  /** The total prompt budget in tokens. Absent means the profile's own default. */
  readonly totalBudgetTokens?: number;
  /** One layer's cap in tokens, for each layer the writer set. A layer absent here keeps its profile budget. */
  readonly layerBudgets: Readonly<Partial<Record<ContextLayerId, number>>>;
}

/**
 * The Agent slice (agent-harness §3). The planner declares a small core of tools and loads the rest on demand; `loadEveryTool`
 * declares every tool on every request instead, for a model that searches poorly. App settings only, never a project file.
 */
export interface AgentSettings {
  readonly loadEveryTool: boolean;
  /**
   * Keep the agent's trace for this tab (agent-harness §5.2): the prompts, replies and tool results of each turn, in memory only, for the Trace
   * tab and its export. On unless turned off; off means nothing is gathered and what was is cleared. The trace itself is never saved.
   */
  readonly keepTraces: boolean;
  /** The permission mode a session starts in (agent-harness §4). `auto` reads as `ask` while `lockAuto` is on. */
  readonly defaultMode: PermissionMode;
  /** Turns Auto mode off: the panel does not offer it and a stored `auto` reads as Ask. */
  readonly lockAuto: boolean;
  /** The limits a turn is held to. A limit left out keeps the harness's default, or is not enforced (agent-harness §4, §7.1). */
  readonly budget: AgentBudgetSettings;
  /**
   * Review drafts before showing them (agent-harness §8): the critic reads a scene draft cold against the brief and the
   * continuity role scans a what-if project carrying it, before the ghost is shown. Off by default — a reviewed scene
   * costs one to three extra model calls.
   */
  readonly reviewDrafts: boolean;
  /** Revise automatically when the review finds a serious problem: at most one round, counted against the turn budget. Off by default. */
  readonly autoReviseDrafts: boolean;
  /**
   * The writer's own rules for the agent, in every project (agent-harness §4, Rules): deny, ask or allow a tool, never a folder, since a binder id
   * belongs to one project. A rule for a folder is made in the binder and kept in that project's file.
   */
  readonly rules: readonly PermissionRule[];
}

/**
 * The writer's limits on their own key. Model calls, tokens, cost, steps and active time are run limits (agent-harness §7.1): held in
 * every mode, each model call's worst case reserved before it is sent. Words changed and documents touched are measured after a card
 * applies and are held only while Accept edits or Auto decides (§4). A tokens, cost or steps limit left empty is not a run limit; Accept
 * edits and Auto still hold a turn to the harness's default for tokens and steps.
 */
export interface AgentBudgetSettings {
  readonly maxModelCalls?: number;
  /** Minutes of work per turn, excluding the time a card waits for the writer. Default `DEFAULT_ACTIVE_MS`. */
  readonly maxActiveMinutes?: number;
  readonly maxTokens?: number;
  readonly maxCostUsd?: number;
  readonly maxWordsChanged?: number;
  readonly maxDocuments?: number;
  readonly maxSteps?: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = Object.freeze({ loadEveryTool: false, defaultMode: 'ask', lockAuto: false, budget: Object.freeze({}), rules: Object.freeze([]), keepTraces: true, reviewDrafts: false, autoReviseDrafts: false });

/** The whole numbers a budget field may hold. A field outside them reads as unset. */
export const AGENT_BUDGET_RANGES = {
  maxModelCalls: [1, 100],
  maxActiveMinutes: [1, 1_440],
  maxTokens: [1_000, 10_000_000],
  maxWordsChanged: [1, 1_000_000],
  maxDocuments: [1, 1_000],
  maxSteps: [1, 500],
} as const;

/**
 * One role's own assignment (provider-gateway §6): the profile it sends through, and the model and thinking level its
 * requests default to. A `profileId` that names no current profile is tolerated here — resolution (providers.ts
 * `resolveForRole`) treats it as "follow" when the named profile is gone.
 */
export interface RoleRef {
  readonly profileId: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
  /**
   * The profiles this role may move to when its own profile cannot answer (provider-gateway §6): at most two, in the order the
   * writer chose. Naming one is the writer's consent to send that role's requests, context included, through it; an absent or empty
   * list keeps the role on its own profile.
   */
  readonly fallbacks?: readonly RoleTargetRef[];
  /**
   * The destinations this role's own steps run on, each one a profile, model and level of its own (provider-gateway §6). A step
   * absent here runs on the role's own choice, so a writer who never opens the section sees no change; naming a profile for a step
   * is the writer's consent to send that step's requests, context included, through it.
   */
  readonly steps?: Readonly<Partial<Record<StepClass, RoleTargetRef>>>;
}

/** One fallback destination: a profile, and the model and level it defaults to. It can hold no fallbacks of its own. */
export interface RoleTargetRef {
  readonly profileId: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
}

/**
 * The task-role routing: which profile a role's calls run on. `chat` is the root: a request under it resolves to
 * its `RoleRef`, else to the active profile. `drafting` and `background` may hold `'follow'` — which is also what
 * an absent entry means — and then resolve through `chat`.
 */
export interface RoleSettings {
  readonly chat?: RoleRef;
  readonly drafting?: RoleRef | 'follow';
  readonly background?: RoleRef | 'follow';
}

export interface AppSettings {
  /**
   * The interface language (§3.1): `'system'` or a catalogue tag. App-level, beside the other settings
   * in `app-db`, and never part of a project. Whether the tag is available in this build is the
   * loader's question; a stored tag this build does not ship falls back with a notice instead of
   * changing what the record means.
   */
  readonly interfaceLanguage: string;
  readonly closeToTray: boolean;
  readonly provider: {
    /** The active profile's id, mirrored from the profile store. `null` when no profile exists yet. */
    readonly activeProfileId: string | null;
    /**
     * The task-role routing (provider-gateway §6). Absent reads as every role following — which is also what a
     * record written before roles existed carries, so no fixup is needed: the previous active profile was already
     * what 'chat' resolves to, and drafting and background follow it.
     */
    readonly roles?: RoleSettings;
  };
  readonly editor: {
    /** The autosave debounce in milliseconds, clamped to 100–5000. */
    readonly autosaveDebounceMs: number;
    /** Whether focus mode hides the binder and the inspector (ui-modules §5.2). On unless the writer turns it off. */
    readonly focusModeHideRails: boolean;
    /**
     * Where an approved agent edit lands (editor-engine §15). `ghost` replaces the text, as the draft preview showed it. `suggestions`
     * keeps the new text but marks the changed words for review. App-wide, never a project field; a change applies to the next
     * document the writer opens.
     */
    readonly agentEditMode: AgentEditMode;
  };
  readonly session: {
    /** The writer's daily target. Absent means no target is set (goals-progress §2.1). */
    readonly dailyTargetWords?: number;
  };
  /** The checkpoint retention limits (command-bus §5.1, config-exposed). */
  readonly retention: RetentionConfig;
  readonly agentSessions: { readonly days: number; readonly count: number };
  readonly firstRun: {
    /** Whether the first-run card has been dismissed. It is shown until the writer dismisses it. */
    readonly dismissed: boolean;
  };
  /** The projects made by the first-run card, which the agent panel offers the demo intents for. */
  readonly sampleProjectIds: readonly string[];
  /**
   * The MCP & tools slice (extensibility §3.1): the master switch and the server list. App-level, never a project file:
   * a repository cannot carry it. Loaded entry by entry, so one broken server never blocks the rest of the settings.
   */
  readonly mcp: McpSettings;
  readonly mcpHooks: McpHooksByProject;
  readonly modelHooks: ModelHooksByProject;
  /**
   * The checks each project's hall suggested and the writer has already answered for (halls.md §10, default 11), by project id: the checks
   * they turned on, or `null` for "not now". The answer is the writer's and lives here, never in the project, for the same reason the checks
   * themselves do; a project with no entry is a suggestion nobody has answered yet.
   */
  readonly hallCheckAnswers: HallCheckAnswers;
  /** The Coherence slice (ui-modules §5.2): the checks a scan runs, the default scope, and the cap on a review's findings. */
  readonly coherence: CoherenceSettings;
  /** The context budgets (context-assembly §3). Empty means the spec's defaults, which is what an unset record means. */
  readonly context: ContextSettings;
  /** The Agent slice: whether every tool is declared on every request. Absent in a record written before it existed, which reads as off. */
  readonly agent: AgentSettings;
}

/** What the writer answered to a hall's suggested checks, by project id (halls.md §10). */
export type HallCheckAnswers = Readonly<Record<string, readonly DeterministicCheckId[] | null>>;

/** The two places an approved agent edit can land (editor-engine §15). */
export const AGENT_EDIT_MODES = ['ghost', 'suggestions'] as const;
export type AgentEditMode = (typeof AGENT_EDIT_MODES)[number];

export const DEFAULT_SETTINGS: AppSettings = Object.freeze({
  interfaceLanguage: 'system',
  closeToTray: false,
  provider: Object.freeze({ activeProfileId: null }),
  editor: Object.freeze({ autosaveDebounceMs: DEFAULT_DEBOUNCE_MS, focusModeHideRails: true, agentEditMode: 'ghost' as AgentEditMode }),
  session: Object.freeze({}),
  retention: DEFAULT_RETENTION,
  agentSessions: Object.freeze({ days: 30, count: 50 }),
  firstRun: Object.freeze({ dismissed: false }),
  sampleProjectIds: Object.freeze([]) as readonly string[],
  mcp: EMPTY_MCP_SETTINGS,
  mcpHooks: Object.freeze({}),
  modelHooks: Object.freeze({}),
  hallCheckAnswers: Object.freeze({}),
  coherence: DEFAULT_COHERENCE_SETTINGS,
  context: Object.freeze({ layerBudgets: Object.freeze({}) }),
  agent: DEFAULT_AGENT_SETTINGS,
});

/** A patch: any field may be given, and the rest keep their values. A `dailyTargetWords` of 0 clears the target. */
export interface SettingsPatch {
  /** `'system'` or a catalogue tag. The switcher publishes this only after a successful activation. */
  readonly interfaceLanguage?: string;
  readonly closeToTray?: boolean;
  /**
   * `roles` replaces the whole routing record: a role set to `'follow'` follows 'chat' again, and `null` (or an
   * empty record) clears every assignment, so each role follows the chat/active choice.
   */
  readonly provider?: { readonly activeProfileId?: string | null; readonly roles?: RoleSettings | null };
  readonly editor?: { readonly autosaveDebounceMs?: number; readonly focusModeHideRails?: boolean; readonly agentEditMode?: AgentEditMode };
  readonly session?: { readonly dailyTargetWords?: number };
  readonly retention?: Partial<RetentionConfig>;
  readonly agentSessions?: { readonly days: number; readonly count: number };
  readonly firstRun?: { readonly dismissed?: boolean };
  readonly sampleProjectIds?: readonly string[];
  readonly mcp?: McpSettings;
  readonly mcpHooks?: McpHooksByProject;
  readonly modelHooks?: ModelHooksByProject;
  /** The whole record: an answer replaces the one it holds, and `null` is "not now". */
  readonly hallCheckAnswers?: HallCheckAnswers;
  readonly coherence?: Partial<CoherenceSettings>;
  /** The whole context record: the Context section saves both budgets together, so a patch replaces them. */
  readonly context?: ContextSettings;
  /** `budget` replaces the whole record, as the Agent section saves its limits together. */
  readonly agent?: Partial<AgentSettings>;
}

/** The steps a role's row offers in Settings, in the order the section shows them (provider-gateway §6). */
export const ROLE_STEP_ROWS: Readonly<Partial<Record<TaskRole, readonly StepClass[]>>> = {
  chat: ['plan', 'draft', 'summarize', 'review'],
  background: ['utility'],
};
