/**
 * The coherence review host-model pair's registry rows and ports. This module is imported by the MCP server, never by the desktop
 * app's first-load path: the app has no host model to answer a brief, so the contract and implementation load only where exposed.
 *
 * A review has two model stages whose second input depends on the first answer. The pair is therefore two-phase: the brief hands
 * out the exact extraction prompts; an apply with only extraction parses them, forms the same candidate pairs and hands back the
 * exact verification prompts, writing nothing; an apply with extraction and verification validates both and publishes the run.
 *
 * **Where each part lives.** The parts are split under `coherence-external/`: `hook-prose.ts` decodes the recorded
 * replies, `params.ts` holds the schemas and response cap, `scope.ts` checks and builds the review scope and input,
 * `brief.ts` and `apply.ts` own the two tools' ports, and `definitions.ts` joins the pair for the registry. This
 * file is the module's face: every name the rest of the harness imports is re-exported here.
 */

export { coherenceHookProse } from './coherence-external/hook-prose.js';
export {
  COHERENCE_PAIR,
  COHERENCE_TOOL_METADATA,
  coherenceMetadataFor,
  coherenceToolEntries,
  createCoherenceBriefPorts,
  coherenceBriefRefusal,
} from './coherence-external/definitions.js';
