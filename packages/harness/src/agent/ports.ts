/**
 * The injected implementations of the four port tools (agent-harness §3), and the cards that show
 * what they will do.
 *
 * - `codex.read` is a read: `@caotang/codex`'s `codexRead`, over the codex the manifest holds.
 * - `scene.draft` applies a drafted scene. Its one write is `editor.replaceRange`, dispatched under
 *   the tool's own grant (command-bus §4, grant inheritance), after a TextAnchor is resolved with
 *   `@caotang/editor`'s ladder (edit-anchors §3). The ladder is the same code the editor's anchored
 *   apply uses; the sync port calls `resolveAnchor` directly because the library preload is async, so
 *   the loop awaits it before the step runs.
 * - `synopsis.fill` writes one `binder.setSynopsis` per document, after every document has been
 *   resolved and every synopsis checked, so a bad document or an over-long synopsis writes nothing.
 * - `continuity.scan` is a read: the findings the loop drafted, after the closed-set check.
 *
 * None of these calls a model. A port that needs a draft finds it in `context.proposal` and refuses
 * with `needs_input` when there is none, so a port can never generate its own text.
 */

import type { PortToolName, ToolPort } from '../types.js';
import { delegatePort } from '../tools/delegate.js';
import { codexReadPort, continuityScanPort, promptVariantPort } from './ports/read-ports.js';
import { sceneDraftPort, synopsisFillPort, shotsDerivePort, promptDraftPort, dialogueDraftPort } from './ports/write-ports.js';

export { codexReadPort, continuityScanPort, promptVariantPort } from './ports/read-ports.js';
export { sceneDraftPort, synopsisFillPort, shotsDerivePort, promptDraftPort, dialogueDraftPort } from './ports/write-ports.js';
export { draftModeRefusal, dialogueApplyPreflight, placement, portPreflights, sceneApplyPreflight, sceneDraftPreflight, shotsApplyPreflight, shotsDeriveScenePreflight } from './ports/preflights.js';
export { previewFor } from './ports/previews.js';

/** The ports this package provides. The raw harness injects nothing; the agent session injects these. */
export function createAgentPorts(): Partial<Record<PortToolName, ToolPort>> {
  return {
    'codex.read': codexReadPort,
    'scene.draft': sceneDraftPort,
    'synopsis.fill': synopsisFillPort,
    'continuity.scan': continuityScanPort,
    'shots.derive': shotsDerivePort,
    'prompt.draft': promptDraftPort,
    'prompt.variant': promptVariantPort,
    'dialogue.draft': dialogueDraftPort,
    // The loop answers a delegation inside a turn; the port is the refusal a call outside one gets (tools/delegate.ts).
    'agent.delegate': delegatePort,
  };
}
