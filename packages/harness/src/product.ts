/**
 * The harness every Caotang host builds (agent-harness.md §11): one factory, so the desktop, the SDK and the MCP server cannot drift
 * apart in which ports they wire.
 *
 * - `ports: 'agent'` wires every port the agent loop drives (`createAgentPorts`), the coherence module's dialogue facts and review
 *   context, and the `coherence.review` model the caller gives. The desktop and the SDK use it.
 * - `ports: 'external'` wires only what needs no model, `codex.read`, and leaves the coherence defaults alone. The MCP server uses
 *   it: it holds no provider profile or key, and a model-backed tool would draft with Caotang's model, not the caller's. Given
 *   `externalPorts` it also wires the host-model pairs, whose model is the caller's.
 */

import type { ProjectState } from '@caotang/store';

import { createAgentPorts, codexReadPort } from './agent/ports.js';
import { dialogueFactsOf } from './coherence-facts.js';
import { reviewContextOf } from './coherence-review-context.js';
import { createHarness, type Harness, type HarnessOptions } from './runtime.js';
import type { CoherenceSource } from './tools/coherence.js';
import type { PictureTranscriptionHost } from './tools/transcription.js';

export interface ProductHarnessOptions {
  readonly state: ProjectState;
  readonly registry?: HarnessOptions['registry'];
  /** 'agent' wires every port (desktop, SDK); 'external' wires only what needs no model (MCP server). */
  readonly ports: 'agent' | 'external';
  readonly externalWrites?: boolean;
  readonly mcp?: HarnessOptions['mcp'];
  /** The writer's checks and the review model; the dialogue facts and review context are wired here, for 'agent' only. */
  readonly coherence?: Pick<CoherenceSource, 'checks' | 'model'>;
  /** Host-backed async tools, notably the picture import/view ports (pictures.md §8.1). */
  readonly asyncPorts?: HarnessOptions['asyncPorts'];
  /** The vision check and review dialog of `pictures.transcribe` (pictures.md §8.4). */
  readonly transcription?: PictureTranscriptionHost;
  readonly skills?: HarnessOptions['skills'];
  /** The shared source observation table and citation records of §5.1 — one instance for the ports and the harness both. */
  readonly sourceObservations?: HarnessOptions['sourceObservations'];
  readonly sourceCitations?: HarnessOptions['sourceCitations'];
  readonly presentAssets?: () => ReadonlySet<string>;
  readonly clock?: () => number;
  readonly notify?: HarnessOptions['notify'];
  readonly history?: HarnessOptions['history'];
  /** The agent rules, read at each call (agent-harness §4). Absent, there are none. */
  readonly rules?: HarnessOptions['rules'];
  /** The hooks, read at each call (hooks.md). Absent, the project's own `agent.hooks`; `[]` runs none. */
  readonly hooks?: HarnessOptions['hooks'];
  readonly mcpHooks?: HarnessOptions['mcpHooks'];
  readonly modelHooks?: HarnessOptions['modelHooks'];
  /**
   * Ports an external host adds to the model-free set of `ports: 'external'`: the MCP server's host-model brief/apply pairs
   * (`createBriefPorts`, tools/briefs.ts). Passed in, not built here, so the app, which has none, does not carry their code.
   */
  readonly externalPorts?: HarnessOptions['ports'];
  /** Host-only registry rows, passed through to the harness (the MCP server's external pairs). */
  readonly additionalEntries?: HarnessOptions['additionalEntries'];
  /** A narrower surface than a project harness, for the home session. Absent, every row is kept. */
  readonly onlyTools?: HarnessOptions['onlyTools'];
  /**
   * A hall's own name in the writer's language, from the definition the host holds (halls.md §7.4). Passed in rather than built here: the
   * definitions are the app's fetched assets, so the harness never carries them, and a host that has none names the hall by its id.
   */
  readonly hallName?: HarnessOptions['hallName'];
}

export function createProductHarness(options: ProductHarnessOptions): Harness {
  const agent = options.ports === 'agent';
  return createHarness({
    state: options.state,
    ...(options.registry === undefined ? {} : { registry: options.registry }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ports: agent ? createAgentPorts() : { 'codex.read': codexReadPort, ...options.externalPorts },
    ...(options.externalWrites === undefined ? {} : { externalWrites: options.externalWrites }),
    ...(options.additionalEntries === undefined ? {} : { additionalEntries: options.additionalEntries }),
    ...(options.onlyTools === undefined ? {} : { onlyTools: options.onlyTools }),
    ...(options.hallName === undefined ? {} : { hallName: options.hallName }),
    ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
    ...(options.sourceObservations === undefined ? {} : { sourceObservations: options.sourceObservations }),
    ...(options.sourceCitations === undefined ? {} : { sourceCitations: options.sourceCitations }),
    ...(options.presentAssets === undefined ? {} : { presentAssets: options.presentAssets }),
    ...(options.asyncPorts === undefined ? {} : { asyncPorts: options.asyncPorts }),
    ...(options.transcription === undefined ? {} : { transcription: options.transcription }),
    ...(options.notify === undefined ? {} : { notify: options.notify }),
    ...(options.history === undefined ? {} : { history: options.history }),
    ...(options.rules === undefined ? {} : { rules: options.rules }),
    // Every host holds an agent to the hooks its project carries, so the desktop, the SDK and the MCP server cannot drift on which.
    hooks: options.hooks ?? (() => options.state.manifest.agent?.hooks),
    ...(!agent || options.mcpHooks === undefined ? {} : { mcpHooks: options.mcpHooks }),
    ...(!agent || options.modelHooks === undefined ? {} : { modelHooks: options.modelHooks }),
    ...(agent
      ? { coherence: { dialogue: dialogueFactsOf, review: reviewContextOf, ...options.coherence } }
      : options.coherence === undefined
        ? {}
        : { coherence: options.coherence }),
  });
}
