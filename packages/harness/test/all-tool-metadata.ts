/** The first-load metadata plus host-only rows, ordered as the outward registry names them. Test-only: production keeps the host rows out of first load. */
import { TOOL_METADATA, TOOL_NAMES, type ToolMetadata, type ToolName } from '../src/index.js';
import { SYNOPSIS_TOOL_METADATA } from '../src/tools/synopsis-external.js';
import { PROMPT_TOOL_METADATA } from '../src/tools/prompt-external.js';
import { CONTINUITY_TOOL_METADATA } from '../src/tools/continuity-external.js';
import { COHERENCE_TOOL_METADATA } from '../src/tools/coherence-external.js';

export const ALL_TOOL_METADATA: readonly ToolMetadata[] = [...TOOL_METADATA, ...SYNOPSIS_TOOL_METADATA, ...PROMPT_TOOL_METADATA, ...CONTINUITY_TOOL_METADATA, ...COHERENCE_TOOL_METADATA]
  // Every row here is a fixed one (macro rows are generated, never in this list), so the names are the tuple's own.
  .sort((a, b) => TOOL_NAMES.indexOf(a.name as ToolName) - TOOL_NAMES.indexOf(b.name as ToolName));
