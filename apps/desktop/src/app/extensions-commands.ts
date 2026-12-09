/**
 * The extension commands' host side (extensions.md §4): the applies, the staging and the app-scope record live here, in the
 * host they belong to, because an extension is app state — never project state, so nothing of this is in `@caotang/store`,
 * where it would ride the first load of every project session. The bus carries the descriptors; this module carries the
 * world-changing half, and the app's lazy extensions host is the only importer.
 */
import {
  ApplyRefusal,
  COMMAND_REGISTRY,
  extensionCommands,
  type ApplyContext,
  type CommandApply,
  type CommandRegistry,
  type ExtensionInstallParams,
  type ExtensionRemoveParams,
  type ExtensionSetEnabledParams,
} from '@caotang/bus';
import { EXTENSIONS_INSTALLED_MAX, loadErrorText, readBundle, type ExtensionBundle, type ExtensionPermission, type SkippedPart, type SuggestedServer } from '@caotang/extensions';
import { t } from '@lingui/core/macro';

/* lingui-set comment="Interpolated values: name is an extension's lowercase name, version its semver, count the whole-number cap of installed extensions" */

import type { Skill } from '@caotang/skills';

export interface ApplyClock {
  now(): number;
}

/**
 * One installed extension, as the app keeps it: the whole bundle's content (it is declarative text, 2 MB at most) and the
 * writer's two facts about it — whether it is on, and the pin the install checked. The pin is re-checked on every load; a
 * mismatch makes the extension inactive until reviewed again (extensions.md §3 step 5).
 */
export interface StoredExtension {
  readonly name: string;
  readonly version: string;
  readonly title: string;
  readonly description: string;
  readonly author?: string;
  readonly pin: string;
  readonly enabled: boolean;
  readonly permissions: readonly ExtensionPermission[];
  readonly skills: readonly Skill[];
  readonly servers: readonly SuggestedServer[];
  readonly readme?: string;
  readonly source: 'caotang' | 'claude-plugin';
  readonly skipped: readonly SkippedPart[];
  readonly installedAt: number;
  /**
   * The bundle's files decoded as the UTF-8 text the reader has already verified them to be, by their path inside the bundle.
   * Kept so an update's diff card names what changed against what is installed, and so the pin can be re-checked on every load:
   * the files are all text, so re-encoding them is byte-identical to what the install read.
   */
  readonly texts: Readonly<Record<string, string>>;
}

/**
 * What the host stores extensions in. IndexedDB behind the desktop's app database, but anything async with these three
 * operations satisfies the applies. `put` replaces the whole record: an update is a put under the same name.
 */
export interface ExtensionStorePort {
  /** Whether the storage behind the port really writes. A stand-in database answers reads as empty, but a write that persists nothing must never report success — the applies refuse before touching it. */
  readonly available: boolean;
  list(): Promise<readonly StoredExtension[]>;
  put(record: StoredExtension): Promise<void>;
  remove(name: string): Promise<void>;
  /**
   * The bundle's suggested MCP servers, created **disabled** (extensions.md §6). The host runs each through the same import
   * checks a pasted entry gets, never overwrites an existing server's key or URL, and reports what it did: the names it created
   * and the names it skipped because a server of the name or the URL already exists. A bundle carries no credential and no
   * trust — the reader has already refused a token, a header or `trustReads`.
   */
  addServers(servers: readonly SuggestedServer[]): Promise<{ readonly created: readonly string[]; readonly skipped: readonly string[] }>;
}

/** One bundle a host has read out of its zip or folder: the files by path, held until the one command that installs them runs. */
export interface StagedExtension {
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** Staging is in memory and single-use, as the skill staging is: `take` hands the files over and forgets them. */
export interface ExtensionStaging {
  stage(files: ReadonlyMap<string, Uint8Array>): string;
  take(token: string): StagedExtension | undefined;
}

/**
 * A registry of exactly the three extension commands, for the host they belong to (extensions.md §4): the app's own command
 * host, never a project's session. Kept out of `createProjectCommandRegistry` on purpose — an extension is app state, so a
 * project's registry has no use for these names, and the applies' code does not belong in every project session.
 */
export function createExtensionCommandRegistry(options: { readonly clock: ApplyClock; readonly port: ExtensionStorePort; readonly staging: ExtensionStaging }): CommandRegistry {
  // Over the bus's descriptor registry: every other command is present as its descriptor and refuses as not wired, so this is a
  // whole registry in type and in fact, and exactly the three extension commands are executable through it.
  return { ...COMMAND_REGISTRY, ...extensionCommandRegistrations({ clock: options.clock, port: options.port, staging: options.staging }) };
}

export function createExtensionStaging(): ExtensionStaging {
  const held = new Map<string, StagedExtension>();
  let next = 0;
  return {
    stage(files) {
      next += 1;
      const token = `stx_${next.toString(36)}_${files.size.toString(36)}`;
      held.set(token, { files: new Map([...files].map(([path, bytes]) => [path, bytes.slice()])) });
      return token;
    },
    take(token) {
      const staged = held.get(token);
      held.delete(token);
      return staged;
    },
  };
}

type ExtensionApply<P> = CommandApply<P, unknown>;

function recordOf(bundle: ExtensionBundle, files: ReadonlyMap<string, Uint8Array>, enabled: boolean, installedAt: number): StoredExtension {
  const texts: Record<string, string> = {};
  const decoder = new TextDecoder();
  for (const [path, bytes] of files) texts[path] = decoder.decode(bytes);
  return {
    name: bundle.manifest.name,
    version: bundle.manifest.version,
    title: bundle.manifest.title,
    description: bundle.manifest.description,
    ...(bundle.manifest.author === undefined ? {} : { author: bundle.manifest.author }),
    pin: bundle.pin,
    enabled,
    permissions: bundle.manifest.permissions,
    skills: bundle.skills,
    servers: bundle.servers,
    ...(bundle.readme === undefined ? {} : { readme: bundle.readme }),
    source: bundle.source,
    skipped: bundle.skipped,
    installedAt,
    texts,
  };
}

/** The one refusal every extension write starts with: a store that cannot persist must never report success (extensions.md §3). */
function refuseUnavailableStorage(port: ExtensionStorePort, target: string): void {
  if (!port.available) {
    throw new ApplyRefusal({
      code: 'io-error',
      message: t`the extension storage of this browser cannot be written, so nothing was installed or changed`,
      target,
      correctiveHint: t`in a private window the storage does not persist; open Caotang in a regular window`,
    });
  }
}

function extensionInstallApply(port: ExtensionStorePort, staging: ExtensionStaging, clock: ApplyClock): ExtensionApply<ExtensionInstallParams> {
  return async (_state, params, context: ApplyContext) => {
    refuseUnavailableStorage(port, 'stagingId');
    const staged = staging.take(params.stagingId);
    if (staged === undefined) {
      throw new ApplyRefusal({ code: 'not-found', message: t`the bundle is no longer held, so nothing was installed`, target: 'stagingId', correctiveHint: t`choose the bundle again` });
    }
    const { bundle, errors } = readBundle(staged.files);
    if (bundle === undefined) {
      const first = errors[0];
      throw new ApplyRefusal({
        code: 'invalid-params',
        message: first === undefined ? t`the bundle could not be read` : loadErrorText(first),
        target: 'stagingId',
        correctiveHint: t`choose a bundle that is a .caotang-ext zip or folder with a manifest.json`,
      });
    }
    const installed = await port.list();
    const existing = installed.find((record) => record.name === bundle.manifest.name);
    if (existing === undefined && installed.length >= EXTENSIONS_INSTALLED_MAX) {
      throw new ApplyRefusal({
        code: 'limit-exceeded',
        message: t`at most ${{ count: EXTENSIONS_INSTALLED_MAX }} extensions can be installed`,
        target: 'stagingId',
        correctiveHint: t`remove an extension you no longer use`,
      });
    }
    // An update keeps the writer's toggle and the first install's stamp; a fresh install starts on (extensions.md §3 step 4: the
    // click is the activation).
    // The servers go in before the record commits, so a failure here leaves nothing installed rather than an extension whose
    // servers were never made; either way the writer retries the one click.
    let createdServers: readonly string[] = [];
    let skippedServers: readonly string[] = [];
    if (bundle.servers.length > 0) {
      const outcome = await port.addServers(bundle.servers);
      createdServers = outcome.created;
      skippedServers = outcome.skipped;
    }
    const record = recordOf(bundle, staged.files, existing?.enabled ?? true, existing?.installedAt ?? clock.now());
    await port.put(record);
    const updating = existing !== undefined;
    context.report({
      affected: [],
      summary: updating ? t`updated the extension “${{ name: record.name }}” ${{ version: record.version }}` : t`installed the extension “${{ name: record.name }}” ${{ version: record.version }}`,
    });
    return {
      name: record.name,
      version: record.version,
      pin: record.pin,
      update: updating,
      skills: bundle.skills.length,
      serversCreated: createdServers,
      serversSkipped: skippedServers,
    };
  };
}

function extensionSetEnabledApply(port: ExtensionStorePort): ExtensionApply<ExtensionSetEnabledParams> {
  return async (_state, params, context) => {
    refuseUnavailableStorage(port, 'name');
    const installed = await port.list();
    const record = installed.find((candidate) => candidate.name === params.name);
    if (record === undefined) {
      throw new ApplyRefusal({ code: 'not-found', message: t`no extension “${{ name: params.name }}” is installed`, target: 'name', correctiveHint: t`install the extension first` });
    }
    if (record.enabled === params.enabled) {
      throw new ApplyRefusal({
        code: 'invalid-params',
        message: params.enabled ? t`the extension “${{ name: params.name }}” is already on` : t`the extension “${{ name: params.name }}” is already off`,
        target: 'enabled',
        correctiveHint: t`nothing changes`,
      });
    }
    await port.put({ ...record, enabled: params.enabled });
    context.report({ affected: [], summary: params.enabled ? t`turned the extension “${{ name: params.name }}” on` : t`turned the extension “${{ name: params.name }}” off` });
    return { name: params.name, enabled: params.enabled };
  };
}

function extensionRemoveApply(port: ExtensionStorePort): ExtensionApply<ExtensionRemoveParams> {
  return async (_state, params, context) => {
    refuseUnavailableStorage(port, 'name');
    const installed = await port.list();
    if (!installed.some((candidate) => candidate.name === params.name)) {
      throw new ApplyRefusal({ code: 'not-found', message: t`no extension “${{ name: params.name }}” is installed`, target: 'name', correctiveHint: t`only an installed extension can be removed` });
    }
    // Removal deletes the pin and the extension's own state, never a project's files, and never a server the writer kept
    // (extensions.md §3.7, §6).
    await port.remove(params.name);
    context.report({ affected: [], summary: t`removed the extension “${{ name: params.name }}”` });
    return { name: params.name };
  };
}

/** The apply, narrowed to the registry's state type (the bus does not type project state; see `commands.ts`'s `narrow`). */
function narrow<P>(apply: ExtensionApply<P>): CommandApply<P, unknown> {
  return apply as CommandApply<P, unknown>;
}

/**
 * The extension registrations, for the store's registry. `extension.install` is registered only when the host injects its
 * staging; all three need the storage port, because the store cannot know where an app keeps its settings.
 */
export function extensionCommandRegistrations(options: {
  readonly clock: ApplyClock;
  readonly port?: ExtensionStorePort;
  readonly staging?: ExtensionStaging;
}): Partial<CommandRegistry> {
  const registrations: Partial<CommandRegistry> = {};
  if (options.port !== undefined) {
    registrations['extension.setEnabled'] = { descriptor: extensionCommands.extensionSetEnabled, apply: narrow(extensionSetEnabledApply(options.port)) };
    registrations['extension.remove'] = { descriptor: extensionCommands.extensionRemove, apply: narrow(extensionRemoveApply(options.port)) };
    if (options.staging !== undefined) {
      registrations['extension.install'] = { descriptor: extensionCommands.extensionInstall, apply: narrow(extensionInstallApply(options.port, options.staging, options.clock)) };
    }
  }
  return registrations;
}
