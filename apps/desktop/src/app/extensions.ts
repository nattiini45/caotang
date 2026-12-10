/**
 * The desktop's end of the extension commands (extensions.md §3): the store port the store package's applies write through,
 * backed by the app database's `extensions` store, and the staging of the bytes the writer picks.
 *
 * An extension is app state, never project state: the records live beside the writer's other installation state, and the
 * suggested servers join the writer's MCP settings **disabled** — the spec's "the writer turns them on" — without a token,
 * a pin or a trust grant, and never over a server already configured under the same name or URL.
 */

import { readBundle } from '@caotang/extensions';
import type { SkillState } from '@caotang/skills';
import type { ExtensionStorePort, StoredExtension } from './extensions-commands.js';

import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  executeAsync,
  execute,
  type BusContext,
  type Command,
  type ExecutionOutcome,
  type CommandError,
  type Result,
} from '@caotang/bus';
import { createEmptyManifest, createProjectState, type ProjectState } from '@caotang/store';
import { createExtensionCommandRegistry, createExtensionStaging } from './extensions-commands.js';

import type { AppDb } from './app-db.js';
import type { McpApp } from './mcp.js';

/**
 * The port over the app database. A stand-in database without the store reads as empty but is not `available`, so the
 * commands refuse their writes cleanly instead of reporting a success nothing persisted.
 */
export function createExtensionPort(db: AppDb | null, mcp: McpApp): ExtensionStorePort {
  const available = db?.extensions !== undefined;
  return {
    available,
    async list(): Promise<readonly StoredExtension[]> {
      // Reads answer empty where there is no store — the Settings list and the skill merge degrade to nothing installed.
      if (!available) return [];
      // The rows are ordered by install time, not by the store's key order: install order is what decides which of two
      // extensions carrying the same skill name is offered (extensions.md §5), so the order the harness merges in must be
      // the order the writer installed. A same-millisecond tie falls back to the name, so the order never wobbles.
      const rows = await (db as AppDb).extensions!.list<StoredExtension>();
      return [...rows].sort((a, b) => a.installedAt - b.installedAt || a.name.localeCompare(b.name));
    },
    put(record: StoredExtension): Promise<void> {
      // Writes never no-op: the applies refuse before they get here, and a caller that slips past them fails loud.
      if (!available) return Promise.reject(new Error('the extension storage of this browser cannot be written'));
      return (db as AppDb).extensions!.put(record.name, record);
    },
    remove(name: string): Promise<void> {
      if (!available) return Promise.reject(new Error('the extension storage of this browser cannot be written'));
      return (db as AppDb).extensions!.delete(name);
    },
    async addServers(servers) {
      const existing = [...mcp.configuredServers()];
      const created: string[] = [];
      const skipped: string[] = [];
      for (const server of servers) {
        // §3.5: a suggested server never overwrites what the writer already has, under either its name or its URL.
        if (existing.some((current) => current.name === server.name || current.url === server.url)) {
          skipped.push(server.name);
          continue;
        }
        // §3.5: created disabled, with no token — a bearer server waits for the writer's own token — and no pins.
        const outcome = await mcp.addServer({ name: server.name, url: server.url, enabled: false });
        if (outcome.ok) {
          created.push(server.name);
          existing.push({ name: server.name, url: server.url });
        } else {
          skipped.push(server.name);
        }
      }
      return { created, skipped };
    },
  };
}

/* ------------------------------------------------------------------ *
 * The app-level command host
 * ------------------------------------------------------------------ */



/**
 * The one execution path of the writer's extension commands (extensions.md §4). An extension is app state, so the commands run
 * on the app's own host rather than a project's session: the audit is the same whether the writer installs from a project's
 * Settings or the home window's, and nothing a project carries can hold them. The state the bus types ask for is an empty
 * project's shell — the commands never touch it, and their descriptors say so (`mutates: 'none'`).
 */
export interface ExtensionCommands {
  /** Installs or updates the bundle whose files were read from the writer's pick. */
  install(files: ReadonlyMap<string, Uint8Array>): Promise<Result<ExecutionOutcome, CommandError>>;
  /** Turns an installed extension on or off. */
  setEnabled(name: string, enabled: boolean): Promise<Result<ExecutionOutcome, CommandError>>;
  /** Removes an installed extension: the pin and the state, never a project's files. */
  remove(name: string): Promise<Result<ExecutionOutcome, CommandError>>;
  /** What is installed, read for the section's list. */
  list(): Promise<readonly StoredExtension[]>;
  /**
   * The installed extensions as the host last read them, synchronously. The harness reads its skills through this at each call,
   * because its catalog is synchronous; the mirror refreshes after every command and at start-up.
   */
  mirror(): readonly StoredExtension[];
  /** React's store hook: bumped after every command, so the section re-reads. */
  subscribe(listener: () => void): () => void;
  version(): number;
}

export function createExtensionCommands(db: AppDb | null, mcp: McpApp): ExtensionCommands {
  const port = createExtensionPort(db, mcp);
  const staging = createExtensionStaging();
  const clock = { now: () => Date.now() };
  const registry = createExtensionCommandRegistry({ clock, port, staging });
  const state: ProjectState = createProjectState(createEmptyManifest('Extensions'));
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const listeners = new Set<() => void>();
  let version = 0;
  const bump = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const bus: BusContext<ProjectState> = {
    state,
    view: createViewState(),
    read: () => state,
    undo,
    log: createActivityLog(),
    idempotency: createIdempotencyCache(),
    notify: () => undefined,
  };
  let ordinal = 0;
  async function run<N extends 'extension.install' | 'extension.setEnabled' | 'extension.remove'>(name: N, params: { stagingId: string } | { name: string; enabled: boolean } | { name: string }): Promise<Result<ExecutionOutcome, CommandError>> {
    ordinal += 1;
    const command = { id: `cmd_ext${String(ordinal).padStart(5, '0')}`, name, params, issuedBy: 'user' as const, createdAt: Date.now() };
    const result = await executeAsync(command as Command, bus, registry);
    bump();
    return result;
  }
  let mirrored: readonly StoredExtension[] = [];
  const refresh = (): Promise<void> =>
    port.list().then((rows) => {
      mirrored = rows;
    });
  void refresh();
  return {
    install(files) {
      return run('extension.install', { stagingId: staging.stage(files) }).then((result) => {
        return refresh().then(() => result);
      });
    },
    setEnabled(name, enabled) {
      return run('extension.setEnabled', { name, enabled }).then((result) => {
        return refresh().then(() => result);
      });
    },
    remove(name) {
      return run('extension.remove', { name }).then((result) => {
        return refresh().then(() => result);
      });
    },
    list: () => port.list(),
    mirror: () => mirrored,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}

/** One host per app: keyed on the MCP service, which the shell makes once. */
const hosts = new WeakMap<McpApp, ExtensionCommands>();

/** The app's extension command host, made once and shared by every Settings open. */
export function extensionCommandsOf(db: AppDb | null, mcp: McpApp): ExtensionCommands {
  const found = hosts.get(mcp);
  if (found !== undefined) return found;
  const made = createExtensionCommands(db, mcp);
  hosts.set(mcp, made);
  return made;
}

/* ------------------------------------------------------------------ *
 * The harness's extension skills
 * ------------------------------------------------------------------ */

/**
 * The skills the writer's extensions offer, as skill states for the harness (extensions.md §5). An extension is read again
 * from the texts its record keeps — the re-check of §3 step 5: the bytes are re-encoded exactly, so a record whose content no
 * longer matches its pin fails the re-read or the pin comparison, and the whole extension is inactive until it is installed
 * again. What passes is `enabled` and `reviewed` by the install itself: the writer read the whole bundle in the card before
 * the click, which is the review a project skill waits for.
 */
export function extensionSkillStates(installed: readonly StoredExtension[]): readonly SkillState[] {
  const states: SkillState[] = [];
  const encoder = new TextEncoder();
  for (const record of installed) {
    if (!record.enabled) continue;
    const files = new Map<string, Uint8Array>();
    for (const [path, text] of Object.entries(record.texts)) files.set(path, encoder.encode(text));
    const { bundle } = readBundle(files);
    if (bundle === undefined || bundle.pin !== record.pin) continue;
    for (const skill of bundle.skills) {
      states.push({ skill, enabled: true, reviewed: true, extensionName: record.name });
    }
  }
  return states;
}

/** One skill-name collision: the loser's skill is not offered because the winner already carries a skill of that name. */
export interface ExtensionSkillClash {
  readonly skill: string;
  readonly loser: string;
  readonly winner: string;
}

/**
 * The skill-name clashes among the installed extensions, resolved exactly the way the harness resolves them (extensions.md §5):
 * only enabled extensions take part, in install order, and the first carrier of a name is offered while a later carrier is not.
 * The spec's rule is that a collision is reported, never resolved silently — this is the report the Extensions list and the
 * install card read.
 */
export function extensionClashes(installed: readonly StoredExtension[]): readonly ExtensionSkillClash[] {
  const winners = new Map<string, string>();
  const clashes: ExtensionSkillClash[] = [];
  for (const row of installed) {
    if (!row.enabled) continue;
    for (const skill of row.skills) {
      const name = skill.frontMatter.name;
      const winner = winners.get(name);
      if (winner === undefined) winners.set(name, row.name);
      else if (winner !== row.name) clashes.push({ skill: name, loser: row.name, winner });
    }
  }
  return clashes;
}

/**
 * The clashes a bundle would carry if it were installed now: its skill names against the enabled extensions already installed,
 * in the same install order the harness merges them. An update is not a clash with itself, so the row of the same name is
 * left out before the candidate is appended — the candidate would land last in install order, behind everything already there.
 */
export function candidateClashes(
  installed: readonly StoredExtension[],
  candidate: { readonly name: string; readonly skills: readonly { readonly frontMatter: { readonly name: string } }[] },
): readonly ExtensionSkillClash[] {
  const others = installed.filter((row) => row.name !== candidate.name);
  const synthetic: StoredExtension = {
    name: candidate.name,
    version: '0',
    title: candidate.name,
    description: '',
    pin: '',
    enabled: true,
    permissions: [],
    skills: candidate.skills as StoredExtension['skills'],
    servers: [],
    source: 'caotang',
    skipped: [],
    installedAt: 0,
    texts: {},
  };
  return extensionClashes([...others, synthetic]).filter((clash) => clash.loser === candidate.name);
}
