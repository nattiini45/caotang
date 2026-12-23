/**
 * The host-model pairs — [agent-harness.md §3](../../../docs/architecture/agent-harness.md), "External-only rows".
 *
 * An outside host has a model, and Caotang has the context and the validators. A `…brief` is a read that returns what the in-app tool
 * would send its model. A drafting brief carries the messages from the same `assemble()`, task and role as the agent loop, over the live project with the default context budgets
 * and no earlier turns; a shots brief carries the derive role and scene text the loop sends. They match the app's drafting call in the first turn of a session with default budgets; a later turn adds the
 * earlier-turns layer (L6), and a loaded skill adds its block. The host's own model writes. A `…apply` takes that reply and runs it through the in-app port (`sceneDraftPort`, `dialogueDraftPort`, `shotsDerivePort`), as the proposal the
 * in-app model call would have produced. The validators, the mode rules, the revision check and the undo group are the in-app ones,
 * because they are the same code. The server holds no provider key, makes no model call and uses no MCP Sampling.
 *
 * A `briefId` ties the two. The {@link BriefLedger} mints it, holds it in memory only, and checks it at apply: the kind, the focus, the
 * mode and the focus's revision. It is a staleness check and not an authorisation token: a call to an apply tool is authorised by the
 * host's confirmation, as any write-confirm tool's is, and the revision the write carries is the ledger's, never the caller's.
 *
 * The extension pairs (synopsis, prompt, continuity, coherence) are host-only rows declared with {@link defineHostPair}; the
 * host-pair registry (`host-pair.ts`) joins them for the MCP server.
 *
 * **Where each part lives.** The parts are split under `briefs/`: `ledger.ts` mints and recalls the briefId,
 * `refusals.ts` builds the shared refusals and param, `held.ts` checks an apply against its brief, `ports.ts`
 * owns the six first-load brief and apply ports, and `pair.ts` declares the extension pairs. This file is the
 * module's face: every name the rest of the harness imports is re-exported here, so importers keep naming
 * `tools/briefs.js`.
 */

// i18n: model-facing

export {
  BRIEF_TTL_MS,
  BRIEF_CAP,
  NO_NAMES,
  createBriefLedger,
  type BriefKind,
  type BriefRecord,
  type BriefLedger,
} from './briefs/ledger.js';
export {
  offLimits,
  otherBrief,
  changedSinceBrief,
  contextChanged,
  needsReply,
  staleRefusal,
  briefIdParam,
} from './briefs/refusals.js';
export { heldBrief, briefRefusal } from './briefs/held.js';
export { FRAMING, hostCall, createBriefPorts, type BriefPortOptions } from './briefs/ports.js';
export { defineHostPair, type HostPairRefusal, type HostPairSpec, type HostPair } from './briefs/pair.js';
