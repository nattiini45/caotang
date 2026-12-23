/**
 * The extension pair declaration (agent-harness.md §3, "External-only rows"): a host-only brief/apply pair's two
 * rows, their registry entries, their ports and the apply's pre-confirmation check, as the host-pair registry joins them.
 */

import { toResultSchema, type CommandError, type Result } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { failure } from '../../errors.js';
import type { ToolMetadata, ToolName } from '../../metadata.js';
import { RESULT_CLOSED, type CallableToolName } from '../../results.js';
import { toJsonSchema, type ObjectSpec } from '../../schema.js';
import type { ToolTargets } from '../../targets.js';
import type { CallParams, PortContext, PortEntry, PortToolName, ToolEntry, ToolPort, ToolValue } from '../../types.js';
import type { BriefLedger } from './ledger.js';
import type { BriefPortOptions } from './ports.js';
import { staleRefusal } from './refusals.js';

type HostToolName = ToolName & PortToolName;

/** A host-only row's metadata as its pair module writes it: what every host-only row shares is filled in here. */
type HostRowMeta = Omit<ToolMetadata, 'name' | 'surface' | 'load' | 'externalOnly' | 'targets'> & { readonly name: HostToolName };

interface HostRowSpec<M> {
  readonly meta: M;
  readonly targets: ToolTargets;
  readonly params: ObjectSpec;
  readonly result: ObjectSpec;
}

/** The refusal an apply would get from its brief, for the server's check before it asks the host to confirm. */
export type HostPairRefusal = (ledger: BriefLedger, params: CallParams, state: ProjectState, withheld?: ReadonlySet<string>) => CommandError | undefined;

/**
 * One extension pair. An apply runs in two steps: `input` checks the call against its brief and prepares what the write takes, and
 * `commit` writes it. The port runs both at the accept; the server's check runs `input` (and `recheck`) before it asks the host.
 */
export interface HostPairSpec<I> {
  /** The brief row, which only reads: its risk and undo are filled in. */
  readonly brief: HostRowSpec<Omit<HostRowMeta, 'risk' | 'undoable'>> & { readonly port: (options: BriefPortOptions) => ToolPort };
  readonly apply: HostRowSpec<HostRowMeta> & {
    /** Whether the call names enough to be checked against a brief; a call that does not is the schema check's to refuse. */
    readonly checkable: (params: CallParams) => boolean;
    readonly input: (ledger: BriefLedger, params: CallParams, state: ProjectState, withheld?: ReadonlySet<string>) => Result<I, CommandError>;
    /** What the server's check also refuses once the brief stands. */
    readonly recheck?: (input: I, params: CallParams) => CommandError | undefined;
    readonly commit: (input: I, params: CallParams, context: PortContext, options: BriefPortOptions) => Result<ToolValue, CommandError>;
  };
  /** Cross-field rules both rows' params share. */
  readonly refine?: (params: CallParams) => CommandError | undefined;
}

/** One extension pair, as the MCP server joins it: its rows, their registry entries, their ports and the apply's pre-confirmation check. */
export interface HostPair {
  readonly metadata: readonly ToolMetadata[];
  readonly applyTool: HostToolName;
  metadataFor(name: string): ToolMetadata | undefined;
  toolEntries(): ReadonlyMap<ToolName, ToolEntry>;
  createPorts(options: BriefPortOptions): Partial<Record<PortToolName, ToolPort>>;
  readonly briefRefusal: HostPairRefusal;
}

const HOST_ONLY = { surface: 'extension', load: 'deferred', externalOnly: true } as const;

/** Declares a brief/apply pair whose rows only an outside host joins (they are not in the first-load table). */
export function defineHostPair<I>(spec: HostPairSpec<I>): HostPair {
  const { apply } = spec;
  const applyPort = (options: BriefPortOptions): ToolPort => (params, context) => {
    const input = apply.input(options.ledger, params, context.state, context.withheld);
    return input.ok ? apply.commit(input.value, params, context, options) : failure(input.error);
  };
  const rows = [
    { ...spec.brief, meta: { ...spec.brief.meta, risk: 'read', undoable: false, ...HOST_ONLY, targets: spec.brief.targets } satisfies ToolMetadata },
    { ...apply, port: applyPort, meta: { ...apply.meta, ...HOST_ONLY, targets: apply.targets } satisfies ToolMetadata },
  ];
  const metadata: readonly ToolMetadata[] = rows.map((row) => row.meta);
  const entryOf = (row: (typeof rows)[number]): PortEntry => {
    const closed = RESULT_CLOSED.has(row.meta.name as CallableToolName);
    return {
      meta: row.meta,
      params: row.params,
      schema: toJsonSchema(row.params),
      ...(spec.refine === undefined ? {} : { refine: spec.refine }),
      result: row.result,
      resultSchema: toResultSchema(row.result, closed),
      resultClosed: closed,
      kind: 'port',
      port: row.meta.name,
    };
  };
  return {
    metadata,
    applyTool: apply.meta.name,
    metadataFor: (name) => metadata.find((meta) => meta.name === name),
    toolEntries: () => new Map<ToolName, ToolEntry>(rows.map((row) => [row.meta.name, entryOf(row)])),
    createPorts: (options) => Object.fromEntries(rows.map((row) => [row.meta.name, row.port(options)])),
    briefRefusal: (ledger, params, state, withheld) => {
      if (!apply.checkable(params)) return undefined;
      const input = apply.input(ledger, params, state, withheld);
      return input.ok ? apply.recheck?.(input.value, params) : staleRefusal(input);
    },
  };
}
