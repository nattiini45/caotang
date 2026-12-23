/**
 * Applying a settings patch: the patched fields replace the current ones and the result is normalised again, so a patch
 * cannot leave the record outside its clamps. Part of the settings model (settings.ts).
 */
import type { AppSettings, SettingsPatch } from './model.js';
import { normalizeSettings } from './normalize.js';

/** Applies a patch to settings and normalises the result, so a patch cannot leave the record outside its clamps. */
export function applyPatch(current: AppSettings, patch: SettingsPatch): AppSettings {
  const next: Record<string, unknown> = {
    interfaceLanguage: patch.interfaceLanguage ?? current.interfaceLanguage,
    closeToTray: patch.closeToTray ?? current.closeToTray,
    provider: { ...current.provider, ...(patch.provider ?? {}) },
    editor: { ...current.editor, ...(patch.editor ?? {}) },
    session: {
      ...current.session,
      ...(patch.session === undefined
        ? {}
        : { dailyTargetWords: patch.session.dailyTargetWords ?? current.session.dailyTargetWords }),
    },
    retention: { ...current.retention, ...(patch.retention ?? {}) },
    agentSessions: patch.agentSessions ?? current.agentSessions,
    firstRun: { ...current.firstRun, ...(patch.firstRun ?? {}) },
    sampleProjectIds: patch.sampleProjectIds ?? current.sampleProjectIds,
    mcp: patch.mcp ?? current.mcp,
    mcpHooks: patch.mcpHooks === undefined ? current.mcpHooks : { ...current.mcpHooks, ...patch.mcpHooks },
    modelHooks: patch.modelHooks === undefined ? current.modelHooks : { ...current.modelHooks, ...patch.modelHooks },
    hallCheckAnswers: patch.hallCheckAnswers ?? current.hallCheckAnswers,
    coherence: { ...current.coherence, ...(patch.coherence ?? {}) },
    context: patch.context ?? current.context,
    agent: { ...current.agent, ...(patch.agent ?? {}) },
  };
  return normalizeSettings(next);
}
