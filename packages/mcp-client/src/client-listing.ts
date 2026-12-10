/**
 * What one server's listing becomes — [extensibility.md §3.4–§3.5](../../../docs/architecture/extensibility.md): the tools with their
 * model-facing names and candidate hashes, the pin delta and fingerprint a review approves, the catalog of resources, templates and
 * prompts, and the snapshots built from them. Pure over a server's settings and what its wire returned.
 */

import { modelSafeAliases } from './alias.js';
import { canonicalJson, pinHash, sha256Hex } from './canonical.js';
import {
  CATALOG_LIMIT,
  catalogFingerprint,
  EMPTY_CATALOG,
  listPrompts,
  listResources,
  listTemplates,
  removedFrom,
  stateOf,
  type Catalog,
} from './catalog.js';
import { asWireError, catalogFailureDetail } from './client-failures.js';
import type { ExternalPromptDescriptor, ExternalResourceDescriptor, ExternalToolDescriptor, McpServerHealth, ReviewCard, ReviewTool } from './client-types.js';
import type { McpServerConfig, ToolPin } from './config.js';
import { diffPins, hasDelta, listingFingerprint, pinsAfterReview, pinStateOf, type ListedPin, type PinDelta } from './pins.js';
import { effectiveRiskOf } from './risk.js';
import { defined } from './util.js';
import type { McpWire, WireAnnotations, WireCapabilities, WireOptions, WireTool } from './wire.js';

/**
 * The model API accepts tool names of this shape only. Every alias the client makes passes it; one that still does not is named as
 * hidden in the health detail.
 */
const USABLE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The longest name the model accepts, which a qualified name (prefix included) may not exceed. */
const QUALIFIED_NAME_MAX = 64;

/**
 * The qualified name a tool is given to the model: `mcp__<serverKey>__<alias>` (§3.5). The alias is the server's own name when the
 * model's rule takes it.
 */
export function qualifiedNameOf(serverKey: string, alias: string): string {
  return `${prefixOf(serverKey)}${alias}`;
}

export function prefixOf(serverKey: string): string {
  return `mcp__${serverKey}__`;
}

export interface ListedTool {
  readonly toolName: string;
  readonly qualifiedName: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly outputSchema?: unknown;
  readonly annotations?: WireAnnotations;
  readonly candidateHash: string;
  readonly usable: boolean;
}

export interface Listing {
  readonly tools: readonly ListedTool[];
  readonly delta: PinDelta;
  readonly removed: readonly string[];
  /** The card's fingerprint: the tools', and the prompts' and templates' when the server lists any (`withCatalog`). */
  readonly fingerprint: string;
  /** The tools' alone, from which the card's is made again when the catalog is listed again. */
  readonly toolsFingerprint: string;
  /** The canonical text of the listing's (name, hash) pairs, to notice a listing that changed since the last one. */
  readonly listedKey: string;
}

export function pinOf(server: McpServerConfig, qualifiedName: string): ToolPin | undefined {
  return Object.hasOwn(server.pinnedTools, qualifiedName) ? server.pinnedTools[qualifiedName] : undefined;
}

/** A tool is enabled when no list narrows the set, or when its name is on the list (§8). */
export function isEnabledTool(server: McpServerConfig, toolName: string): boolean {
  return server.enabledTools === undefined || server.enabledTools.includes(toolName);
}

export async function buildListing(server: McpServerConfig, tools: readonly WireTool[]): Promise<Listing> {
  const seen = new Set<string>();
  const listed: ListedTool[] = [];
  const ordered = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // The model sees each tool's alias (alias.ts); the server still gets its own name in tools/call.
  const aliases = await modelSafeAliases(ordered.map((tool) => tool.name), QUALIFIED_NAME_MAX - prefixOf(server.key).length);
  for (const tool of ordered) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    const description = tool.description ?? '';
    const inputSchema = tool.inputSchema ?? { type: 'object' };
    const qualifiedName = qualifiedNameOf(server.key, aliases.get(tool.name) ?? tool.name);
    const optional = defined({ outputSchema: tool.outputSchema, annotations: tool.annotations });
    listed.push({
      toolName: tool.name,
      qualifiedName,
      description,
      inputSchema,
      ...optional,
      candidateHash: await pinHash({ toolName: tool.name, description, inputSchema, ...optional }),
      usable: USABLE_NAME.test(qualifiedName),
    });
  }
  const pins = listed.map((tool) => ({ qualifiedName: tool.qualifiedName, hash: tool.candidateHash }));
  const names = new Set(pins.map((pin) => pin.qualifiedName));
  const removed = Object.keys(server.pinnedTools).filter((name) => !names.has(name)).sort();
  const fingerprint = await listingFingerprint(pins, removed);
  return {
    tools: listed,
    delta: diffPins(server.pinnedTools, pins),
    removed,
    fingerprint,
    toolsFingerprint: fingerprint,
    listedKey: canonicalJson(pins.map((pin) => [pin.qualifiedName, pin.hash])),
  };
}

/** The card's fingerprint with the prompts and templates in it, when there are any. A server with none keeps the tools' fingerprint as it was. */
export async function withCatalog(listing: Listing, catalog: Catalog): Promise<Listing> {
  const fingerprint = catalog.fingerprint === '' ? listing.toolsFingerprint : await sha256Hex(`${listing.toolsFingerprint}:${catalog.fingerprint}`);
  return { ...listing, fingerprint };
}

/** Whether the health says a live connection produced the listing. */
export function isLive(health: McpServerHealth): boolean {
  return health.state === 'connected' || health.state === 'healthy';
}

export function descriptorOf(server: McpServerConfig, tool: ListedTool, health: McpServerHealth): ExternalToolDescriptor {
  const pinState = pinStateOf(server.pinnedTools, tool.qualifiedName, tool.candidateHash);
  const effectiveRisk = effectiveRiskOf({
    pinVerified: pinState === 'verified',
    // A server with no live connection has no reviewed listing to trust, so its tools stay confirm-only (§3.4).
    pendingReview: health.pendingReview === true || !isLive(health),
    trustReads: server.trustReads,
    ...defined({ readOnlyHint: tool.annotations?.readOnlyHint }),
  });
  return {
    qualifiedName: tool.qualifiedName,
    serverKey: server.key,
    serverName: server.name,
    toolName: tool.toolName,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...defined({ outputSchema: tool.outputSchema, annotations: tool.annotations }),
    candidateHash: tool.candidateHash,
    ...defined({ pin: pinOf(server, tool.qualifiedName) }),
    pinState,
    enabled: isEnabledTool(server, tool.toolName),
    effectiveRisk,
    deferred: true,
  };
}

export function resourceDescriptors(server: McpServerConfig, catalog: Catalog): ExternalResourceDescriptor[] {
  const base = { serverKey: server.key, serverName: server.name };
  return [
    ...catalog.resources.map((resource) => ({
      ...base,
      uri: resource.uri,
      template: false,
      name: resource.name,
      description: resource.description,
      ...defined({ mimeType: resource.mimeType }),
      // A plain resource is not pinned: its contents are data, and its name is a label on a picker.
      pinState: 'verified' as const,
    })),
    ...catalog.templates.map((template) => ({
      ...base,
      uri: template.uriTemplate,
      template: true,
      name: template.name,
      description: template.description,
      ...defined({ mimeType: template.mimeType }),
      pinState: stateOf(server.pinnedTemplates, template.uriTemplate, template.candidateHash),
    })),
  ];
}

export function promptDescriptors(server: McpServerConfig, catalog: Catalog, connectionGeneration: number): ExternalPromptDescriptor[] {
  return catalog.prompts.map((prompt) => ({
    serverKey: server.key,
    serverName: server.name,
    name: prompt.name,
    description: prompt.description,
    arguments: prompt.arguments.map((argument) => ({ ...argument })),
    candidateHash: prompt.candidateHash,
    connectionGeneration,
    pinState: stateOf(server.pinnedPrompts, prompt.name, prompt.candidateHash),
  }));
}

export function reviewCardOf(server: McpServerConfig, listing: Listing, catalog: Catalog | undefined): ReviewCard {
  const tools: ReviewTool[] = listing.tools.map((tool) => ({
    qualifiedName: tool.qualifiedName,
    toolName: tool.toolName,
    status: pinStateOf(server.pinnedTools, tool.qualifiedName, tool.candidateHash),
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...defined({ outputSchema: tool.outputSchema, annotations: tool.annotations }),
    candidateHash: tool.candidateHash,
    ...defined({ previousHash: pinOf(server, tool.qualifiedName)?.hash }),
    enabled: isEnabledTool(server, tool.toolName),
  }));
  // A removed tool is named as the server named it, which its pin keeps. A pin from before that was kept shows the alias the model knew it by.
  const removed = listing.removed.map((qualifiedName) => ({
    qualifiedName,
    toolName: pinOf(server, qualifiedName)?.toolName ?? qualifiedName.slice(prefixOf(server.key).length),
    previousHash: pinOf(server, qualifiedName)?.hash ?? '',
  }));
  const prompts = (catalog?.prompts ?? []).map((prompt) => ({
    name: prompt.name,
    status: stateOf(server.pinnedPrompts, prompt.name, prompt.candidateHash),
    description: prompt.description,
    arguments: prompt.arguments.map((argument) => ({ ...argument })),
  }));
  const resourceTemplates = (catalog?.templates ?? []).map((template) => ({
    uriTemplate: template.uriTemplate,
    name: template.name,
    status: stateOf(server.pinnedTemplates, template.uriTemplate, template.candidateHash),
    description: template.description,
    ...defined({ mimeType: template.mimeType }),
  }));
  // A pin is "removed" only when the list it belongs to was read: a list that failed says nothing about what is gone.
  const removedPrompts =
    catalog === undefined || catalog.promptsUnavailable !== undefined ? [] : removedFrom(server.pinnedPrompts, prompts.map((prompt) => prompt.name));
  const removedTemplates =
    catalog === undefined || catalog.resourcesUnavailable !== undefined
      ? []
      : removedFrom(server.pinnedTemplates, resourceTemplates.map((template) => template.uriTemplate));
  const toolKind = listing.delta.firstConnect ? 'first-connect' : hasDelta(listing.delta) ? 'changed' : 'current';
  const catalogPending =
    [...prompts, ...resourceTemplates].some((item) => item.status !== 'verified') || removedPrompts.length + removedTemplates.length > 0;
  return {
    serverKey: server.key,
    serverName: server.name,
    kind: toolKind === 'current' && catalogPending ? 'changed' : toolKind,
    fingerprint: listing.fingerprint,
    tools,
    removed,
    prompts,
    resourceTemplates,
    removedPrompts,
    removedTemplates,
  };
}

/**
 * Lists resources, templates and prompts on an open connection. It never throws and never touches the server's health: a part that
 * fails is told with its reason. A server that does not advertise a feature is not asked for it.
 */
export async function loadCatalog(
  server: McpServerConfig,
  wire: McpWire,
  listTimeoutMs: number,
  refresh: Pick<WireOptions, 'cacheMode' | 'signal'> = {},
): Promise<Catalog> {
  const options = { timeoutMs: listTimeoutMs, ...defined({ signal: refresh.signal }) };
  const unavailable = (error: unknown, method: 'resources/list' | 'prompts/list'): string => catalogFailureDetail(asWireError(error), listTimeoutMs, method);
  let caps: WireCapabilities;
  try {
    caps = await wire.capabilities(options);
  } catch (error) {
    return { ...EMPTY_CATALOG, resourcesUnavailable: unavailable(error, 'resources/list'), promptsUnavailable: unavailable(error, 'prompts/list') };
  }
  let catalog: Catalog = EMPTY_CATALOG;
  if (caps.resources) {
    try {
      const listing = await wire.listResources(options);
      catalog = {
        ...catalog,
        cut: listing.resources.length > CATALOG_LIMIT || listing.templates.length > CATALOG_LIMIT,
        resources: listResources(listing.resources.slice(0, CATALOG_LIMIT)),
        templates: await listTemplates(listing.templates.slice(0, CATALOG_LIMIT)),
      };
    } catch (error) {
      catalog = { ...catalog, resourcesUnavailable: unavailable(error, 'resources/list') };
    }
  }
  if (caps.prompts) {
    try {
      const listing = await wire.listPrompts({ ...options, ...defined({ cacheMode: refresh.cacheMode }) });
      catalog = { ...catalog, cut: catalog.cut || listing.length > CATALOG_LIMIT, prompts: await listPrompts(listing.slice(0, CATALOG_LIMIT)) };
    } catch (error) {
      catalog = { ...catalog, promptsUnavailable: unavailable(error, 'prompts/list') };
    }
  }
  return catalogFor(server, catalog);
}

/** The catalog with its fingerprint over the server's pins as they are now. */
export async function catalogFor(server: McpServerConfig, catalog: Catalog): Promise<Catalog> {
  const removed = {
    prompts: catalog.promptsUnavailable === undefined ? removedFrom(server.pinnedPrompts, catalog.prompts.map((prompt) => prompt.name)) : [],
    templates: catalog.resourcesUnavailable === undefined ? removedFrom(server.pinnedTemplates, catalog.templates.map((template) => template.uriTemplate)) : [],
  };
  return { ...catalog, fingerprint: await catalogFingerprint(catalog.prompts, catalog.templates, removed) };
}

/** What a review keeps of the catalog: each prompt and template at the hash the person saw. A list that failed leaves its pins as they were. */
export function pinCatalog(server: McpServerConfig, catalog: Catalog | undefined, now: () => string): void {
  if (catalog === undefined) return;
  const at = now();
  // An empty map is not kept, so a server with no prompts or templates is saved as it always was.
  const review = (field: 'pinnedPrompts' | 'pinnedTemplates', listed: readonly ListedPin[]): void => {
    const pins = pinsAfterReview(server[field] ?? {}, listed, at);
    if (Object.keys(pins).length === 0) delete server[field];
    else server[field] = pins;
  };
  if (catalog.promptsUnavailable === undefined) {
    review('pinnedPrompts', catalog.prompts.map((prompt) => ({ qualifiedName: prompt.name, hash: prompt.candidateHash })));
  }
  if (catalog.resourcesUnavailable === undefined) {
    review('pinnedTemplates', catalog.templates.map((template) => ({ qualifiedName: template.uriTemplate, hash: template.candidateHash })));
  }
}
