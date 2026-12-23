/**
 * The four host-model extension pairs joined: synopsis, prompt, continuity and coherence. Each pair is declared once with
 * `defineHostPair` (briefs.ts) in its own module; a host that answers briefs with its own model (the MCP server) takes them from
 * here as one set of metadata, registry rows, ports and pre-confirmation checks.
 */

import type { ToolMetadata, ToolName } from '../metadata.js';
import type { PortToolName, ToolEntry, ToolPort } from '../types.js';
import type { BriefPortOptions, HostPair, HostPairRefusal } from './briefs.js';
import { COHERENCE_PAIR } from './coherence-external.js';
import { CONTINUITY_PAIR } from './continuity-external.js';
import { PROMPT_PAIR } from './prompt-external.js';
import { SYNOPSIS_PAIR } from './synopsis-external.js';

export { defineHostPair, type HostPair, type HostPairRefusal, type HostPairSpec } from './briefs.js';

const HOST_PAIRS: readonly HostPair[] = [SYNOPSIS_PAIR, PROMPT_PAIR, CONTINUITY_PAIR, COHERENCE_PAIR];

/** Every host-only row's metadata, in pair order. */
export const HOST_PAIR_METADATA: readonly ToolMetadata[] = HOST_PAIRS.flatMap((pair) => pair.metadata);

/** A host-only row's metadata, for server-side lookup paths that do not hold a harness entry. */
export function hostPairMetadataFor(name: string): ToolMetadata | undefined {
  return HOST_PAIR_METADATA.find((meta) => meta.name === name);
}

/** The registry rows of every pair, for the host to add to the first-load table. */
export function hostModelToolEntries(): ReadonlyMap<ToolName, ToolEntry> {
  return new Map(HOST_PAIRS.flatMap((pair) => [...pair.toolEntries()]));
}

/** The ports of every pair over one ledger. */
export function createHostModelPorts(options: BriefPortOptions): Partial<Record<PortToolName, ToolPort>> {
  return Object.assign({}, ...HOST_PAIRS.map((pair) => pair.createPorts(options))) as Partial<Record<PortToolName, ToolPort>>;
}

/** Each apply row's check against its brief, by the apply's name. */
export const HOST_PAIR_REFUSALS: Readonly<Record<string, HostPairRefusal>> = Object.fromEntries(HOST_PAIRS.map((pair) => [pair.applyTool, pair.briefRefusal]));
