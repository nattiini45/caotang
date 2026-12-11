/** Every tool one harness has, with what a caller needs to decide whether to call it (runtime.ts `Harness.tools`). */

import type { NativeIndexRow } from '@caotang/mcp-client';

import { TOOL_NAMES, metadataFor, type ToolName } from '../metadata.js';
import type { AsyncToolPort, PortToolName, ToolEntry, ToolPort } from '../types.js';
import type { ToolListing } from './types.js';

/** How a port tool is wired: a synchronous port, an async-only one, or none. */
export type PortWiring = 'sync' | 'async' | undefined;

export interface ToolListDeps {
  readonly entries: ReadonlyMap<ToolName, ToolEntry>;
  readonly ports: Readonly<Partial<Record<PortToolName, ToolPort>>>;
  readonly asyncPorts: Readonly<Partial<Record<PortToolName, AsyncToolPort>>>;
  /** A restricted harness (the home session) leaves first-load rows out on purpose. */
  readonly restricted: boolean;
  readonly macroRows: () => readonly ToolListing[];
}

export interface ToolList {
  readonly wiring: (port: PortToolName) => PortWiring;
  /** The registry's rows, then the macro rows the writer's reviews cover. */
  list(): readonly ToolListing[];
  /** The rows `tool.search` may load: deferred, callable and wired, in registry order, so a search never offers a tool that would be refused. */
  searchable(loadedNative: readonly string[]): readonly NativeIndexRow[];
}

/** A row a turn may be offered: callable, wired, and not only for an external caller. */
export const offerable = (tool: ToolListing): boolean => tool.callable && tool.wired && tool.externalOnly !== true;

export function createToolList({ entries, ports, asyncPorts, restricted, macroRows }: ToolListDeps): ToolList {
  const wiring = (port: PortToolName): PortWiring => (ports[port] !== undefined ? 'sync' : asyncPorts[port] !== undefined ? 'async' : undefined);
  /**
   * Memoized on first read: `TOOL_METADATA` is static and `entries`/`ports`/`asyncPorts` are closed at creation, and a plan with many
   * steps reads the listing for every step. The rows are shared by reference, so nothing may mutate them.
   */
  let cached: readonly ToolListing[] | undefined;
  const base = (): readonly ToolListing[] => {
    if (cached !== undefined) return cached;
    const rows: ToolListing[] = [];
    const ordered = [...TOOL_NAMES, ...[...entries.keys()].filter((name) => !(TOOL_NAMES as readonly string[]).includes(name))];
    for (const name of ordered) {
      const entry = entries.get(name);
      if (entry === undefined) {
        // A first-load row missing from an unrestricted harness is a defect.
        if (!restricted && metadataFor(name) !== undefined) throw new Error(`no entry for tool "${name}"`);
        continue;
      }
      const wired = entry.kind === 'port' ? wiring(entry.port) : undefined;
      rows.push({
        ...entry.meta,
        callable: entry.kind !== 'protocol',
        wired: entry.kind === 'native' || wired !== undefined,
        async: wired === 'async',
        schema: entry.schema,
        ...(entry.kind === 'protocol' ? {} : { resultSchema: entry.resultSchema }),
      });
    }
    cached = rows;
    return rows;
  };
  const list = (): readonly ToolListing[] => {
    const generated = macroRows();
    return generated.length === 0 ? base() : [...base(), ...generated];
  };

  return {
    wiring,
    list,
    searchable: (loadedNative) => list()
      .filter((tool) => tool.load === 'deferred' && offerable(tool))
      .filter((tool) => tool.name !== 'skill.read' || loadedNative.includes('skill.read'))
      .map((tool) => ({ source: 'native', name: tool.name, description: tool.description, keywords: tool.keywords ?? [], risk: tool.risk === 'read' ? 'read' : 'write' })),
  };
}
