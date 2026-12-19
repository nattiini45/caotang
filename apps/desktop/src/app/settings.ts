/**
 * The app's settings, typed (ui-modules §5.1), with the clamps §5.2 states and the rule §5.1 gives for a stored value that
 * is missing or wrong: it loads to its default, field by field, and the rest of the record is kept.
 *
 * What is not here, and why:
 * - **Theme** stays in the browser's local storage (app/theme.ts). The page must choose its colours before its first paint,
 *   which happens before any database is open, and the theme specs read that key directly.
 * - **Interface** (Classic or Modern, app/interface.ts) is kept beside the theme in local storage (`caotang.interface`) for the same
 *   reason: it is on the page before its first paint.
 * - **Provider profiles** are not settings. They live in the app database with their own store (providers.ts), because the
 *   gateway owns their validation and their identity. The active profile is mirrored here only for the record §5.1 names.
 * - **Coherence** (the checks a scan runs, the default scope, the cap on a review) and **MCP** are slices here, each read by its
 *   own section (ui-modules §5.2). **Context budgets** are here too (the `context` record), and the assembler honours the
 *   layers they name: the codex, the story so far and the continuity tail (context-assembly §3).
 *
 * The parts live in `settings/`: `model` (shapes, defaults, ranges and tables), `coerce` (record and integer coercion), `roles`
 * (the role-routing reader), `normalize` (the stored-record readers), `context` (the context-budget slice) and `patch` (applying
 * a patch). This module re-exports them as one model.
 */

export { AGENT_BUDGET_RANGES, AGENT_EDIT_MODES, CHECKPOINT_CAP_MAX, CHECKPOINT_DAYS_MAX, CONTEXT_LAYER_MAX, CONTEXT_LAYER_MIN, CONTEXT_LAYERS, CONTEXT_TOTAL_MAX, CONTEXT_TOTAL_MIN, DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEFAULT_AGENT_SETTINGS, DEFAULT_COHERENCE_SETTINGS, DEFAULT_DEBOUNCE_MS, DEFAULT_SETTINGS, REVIEW_SCOPES, ROLE_STEP_ROWS, TARGET_MAX_WORDS } from './settings/model.js';
export type { AgentBudgetSettings, AgentEditMode, AgentSettings, AppSettings, CoherenceSettings, ContextLayerId, ContextSettings, HallCheckAnswers, ReviewScope, RoleRef, RoleSettings, RoleTargetRef, SettingsPatch } from './settings/model.js';
export { clampInteger } from './settings/coerce.js';
export { normalizeRoleSettings } from './settings/roles.js';
export { enabledChecksOf, hallCheckAnswersOf, mcpLoadWarnings, normalizeAgent, normalizeInterfaceLanguage, normalizeSettings, reviewScopeOf, targetOf } from './settings/normalize.js';
export { contextConfigOf, contextWarningOf, normalizeContext } from './settings/context.js';
export { applyPatch } from './settings/patch.js';
