/**
 * In-memory project state — the thing the artifact is a serialization of (project-format.md §8: "open artifact → mutate →
 * export → diff against in-memory project state = empty").
 *
 * The per-document `revision` counter is in memory only (§4): it is concurrency state, not content, so it is not in
 * `caotang.json`.
 */

import { isRecord, newId } from '@caotang/ids';
import { siblingOrderInTree } from '@caotang/bus';
import type { SkillFile } from '@caotang/skills';
import type { SourcesFileData } from '@caotang/sources';
import type { Manifest, NodeType, TreeNode } from './manifest.js';
import type { CoherenceState } from './coherence-state.js';
import { emptyDerived, isFixedRoot, nextSiblingOrder } from './create.js';
import { countBody, WORD_RULE_VERSION, wordRuleInUse } from './word-count.js';
import { isBodyType } from './paths.js';
import { refuseReferenceToRemoval } from './asset-removals.js';
import { cloneAgentFiles, emptyAgentFiles, type AgentFiles } from './agent-files.js';

export interface DocumentRecord {
  readonly id: string;
  /** Body text, no front matter, no title heading, no trailing newline. */
  body: string;
  /** Monotonic; bumped on every mutation (§4). Not serialized. */
  revision: number;
}

export interface ProjectState {
  manifest: Manifest;
  readonly documents: Map<string, DocumentRecord>;
  revisionFloors?: Map<string, number>;
  /**
   * `codex/<id>.md` files this load saw and declined to import (front matter that does not parse). Decided at load and
   * honoured by the save's prune, so the one copy of a hand-written description is never deleted as un-owned. Not in
   * `caotang.json`; it rides the runtime store's project row so a rehydrated state still remembers.
   */
  readonly declinedCodexFiles: Set<string>;
  /**
   * `docs/<id>.md` files this load declined: one named for a node that is not a document, and a body whose bytes are not
   * UTF-8 (its node is held with no body record, and the writer skips it while its file is in place). Kept out of the
   * prune like {@link declinedCodexFiles}, and persisted the same way.
   */
  readonly declinedDocFiles: Set<string>;
  /**
   * The text of every declined file, by path, as the load read it: `writeProject` carries it into a target that does not
   * hold the file (so an export stays lossless) and never rewrites a file a target has.
   */
  readonly declinedText: Map<string, string>;
  /**
   * The project's skills, `.agents/skills/<folder>/…`, as bytes by folder (extensibility.md §10), so a save writes back
   * exactly what the load read. A folder the load declined is not here. Kept on the project row (`ProjectRow.skillFiles`).
   */
  readonly skills: Map<string, SkillFile[]>;
  /**
   * The carried extensions, `.agents/extensions/<name>/…`, as bytes by name (extensions.md §7). No command alters a
   * carried byte. Kept on the project row (`ProjectRow.carriedFiles`).
   */
  readonly carriedExtensions: Map<string, { readonly path: string; readonly bytes: Uint8Array }[]>;
  /** Skill files the writer removed since the last write, by path: a save removes these and only these. Not persisted. */
  readonly removedSkillFiles: Set<string>;
  /**
   * `CAOTANG.md` (or the `AGENTS.md` it falls back to) and `memory/` (agent-files.ts). Replaced whole by the commands that
   * change it, never edited in place. Kept on the project row (`ProjectRow.agentFiles`).
   */
  agentFiles: AgentFiles;
  /** Agent files the writer removed since the last write, by path: a save removes these and only these. Not persisted. */
  readonly removedAgentFiles: Set<string>;
  /** The coherence file, when one is open (coherence.md §3); coherence-state.ts says why an apply cannot do the I/O. */
  coherence?: CoherenceState;
  /** The source shelf's metadata (`sources.json`), when this load read one; the bytes stay in the artifact rows. */
  sources?: SourcesFileData;
}

/**
 * The one constructor every project state goes through. A manifest that arrives without a `derived` block (validate.ts
 * does not refuse one) gets an empty, uncounted one here, so the type is true and the next save does not throw.
 */
export function createProjectState(manifest: Manifest, options: { readonly now?: Date } = {}): ProjectState {
  if (!isDerived(manifest.derived)) manifest.derived = emptyDerived(isoNow(options.now));
  return {
    manifest,
    documents: new Map(),
    revisionFloors: new Map(),
    declinedCodexFiles: new Set(),
    declinedDocFiles: new Set(),
    declinedText: new Map(),
    skills: new Map(),
    carriedExtensions: new Map(),
    removedSkillFiles: new Set(),
    agentFiles: emptyAgentFiles(),
    removedAgentFiles: new Set(),
  };
}

/**
 * A copy of a state that shares nothing mutable with it, so a write made from the copy cannot change the original.
 * `writeProject` stamps `project.modifiedAt` on what it writes from, so an export writes from a copy.
 */
export function cloneProjectState(state: ProjectState): ProjectState {
  const copy = createProjectState(structuredClone(state.manifest));
  for (const [id, record] of state.documents) {
    copy.documents.set(id, { id, body: record.body, revision: record.revision });
  }
  for (const [id, revision] of state.revisionFloors ?? []) copy.revisionFloors!.set(id, revision);
  for (const name of state.declinedCodexFiles) copy.declinedCodexFiles.add(name);
  for (const name of state.declinedDocFiles) copy.declinedDocFiles.add(name);
  for (const [path, text] of state.declinedText) copy.declinedText.set(path, text);
  for (const [folder, files] of state.skills) copy.skills.set(folder, files.map((file) => ({ path: file.path, bytes: file.bytes.slice() })));
  for (const [name, files] of state.carriedExtensions) copy.carriedExtensions.set(name, files.map((file) => ({ path: file.path, bytes: file.bytes.slice() })));
  for (const path of state.removedSkillFiles) copy.removedSkillFiles.add(path);
  copy.agentFiles = cloneAgentFiles(state.agentFiles);
  for (const path of state.removedAgentFiles) copy.removedAgentFiles.add(path);
  return copy;
}

function isDerived(value: unknown): value is Manifest['derived'] {
  return (
    isRecord(value) &&
    typeof value.computedAt === 'string' &&
    typeof value.wordCounts === 'object' &&
    value.wordCounts !== null
  );
}

function isoNow(now: Date | undefined): string {
  return (now ?? new Date()).toISOString();
}

/**
 * §2's "loader recomputes on open if absent". Rebuilds when the map is empty (every manifest written before counts existed
 * holds `{}`) or was counted with an older words rule than this engine uses; otherwise the map is left as it is, since §2
 * allows it stale. The rule version only moves up, and the rebuild is in memory only.
 */
export function rebuildDerived(state: ProjectState, options: { now?: Date } = {}): void {
  const derived = state.manifest.derived;
  const rule = wordRuleInUse();
  if (Object.keys(derived.wordCounts).length > 0 && (derived.ruleVersion ?? 1) >= rule) return;
  for (const record of state.documents.values()) {
    derived.wordCounts[record.id] = countBody(record.body).words;
  }
  if (rule === WORD_RULE_VERSION) derived.ruleVersion = rule;
  else delete derived.ruleVersion;
  derived.computedAt = isoNow(options.now);
}

/** Record one document's §9 count, with no `computedAt` stamp. */
function putBodyCount(state: ProjectState, id: string, body: string): void {
  state.manifest.derived.wordCounts[id] = countBody(body).words;
}

export function nodeById(state: ProjectState, id: string): TreeNode | undefined {
  return state.manifest.tree.find((n) => n.id === id);
}

export function documentIds(state: ProjectState): string[] {
  return state.manifest.tree
    .filter((n) => n.type === 'document')
    .map((n) => n.id)
    .sort();
}

export function getBody(state: ProjectState, id: string): string {
  return state.documents.get(id)?.body ?? '';
}

export function getRevision(state: ProjectState, id: string): number {
  return state.documents.get(id)?.revision ?? 0;
}

export function getRevisionFloor(state: ProjectState, id: string): number {
  return Math.max(state.revisionFloors?.get(id) ?? 0, getRevision(state, id));
}

export function removeDocument(state: ProjectState, id: string): void {
  const record = state.documents.get(id);
  if (record === undefined) return;
  (state.revisionFloors ??= new Map()).set(id, getRevisionFloor(state, id));
  state.documents.delete(id);
}

/**
 * Write a document body and bump its revision: the one path every body mutation (an undo's restore included) flows
 * through, so it is §9's "per revision" producer of the word count and its stamp. An unchanged body records nothing, and
 * the revision only ever rises.
 */
export function setBody(
  state: ProjectState,
  id: string,
  body: string,
  options: { now?: Date } = {},
): void {
  const record = state.documents.get(id);
  if (!record) throw new Error(`no document record for "${id}"`);
  if (record.body === body) return;
  // A sweep removing a picture file right now holds it against new references (asset-removals.ts).
  refuseReferenceToRemoval(state, record.body, body);
  record.body = body;
  record.revision = getRevisionFloor(state, id) + 1;
  (state.revisionFloors ??= new Map()).set(id, record.revision);
  putBodyCount(state, id, body);
  state.manifest.derived.computedAt = isoNow(options.now);
}

export interface AddDocumentOptions {
  parentId: string;
  title: string;
  body?: string;
  /** Defaults to a `document`. A `dialogue` container is the other type that holds a body (dialogue-narrative.md §2.1). */
  type?: NodeType;
  /** The media-track kind marker (screenplay.md §2.1, dialogue-narrative.md §2.1); absent on a prose document. */
  kind?: string;
  status?: string | null;
  label?: string | null;
  keywords?: string[];
  synopsis?: string;
  notes?: string;
  now?: Date;
  /** Test seam for fixture-stable ids; production omits it. */
  id?: string;
}

/** Options for a node that holds no body: a folder (the default type), or a shot card (storyboard.md §2.1). */
export interface AddNodeOptions {
  parentId: string;
  title: string;
  type?: NodeType;
  kind?: string;
  now?: Date;
  id?: string;
}

/** A new node at `maxSiblingOrder + 10` (§2's gap encoding), under a fresh or a free given id. */
function newNode(state: ProjectState, options: AddDocumentOptions, type: NodeType): TreeNode {
  const taken = new Set(state.manifest.tree.map((n) => n.id));
  const id = options.id ?? newId('n', { taken });
  if (taken.has(id)) throw new Error(`node id "${id}" is already in use`);
  const created = isoNow(options.now);
  return {
    id,
    parentId: options.parentId,
    type,
    title: options.title,
    order: nextSiblingOrder(state.manifest.tree, options.parentId),
    status: options.status ?? null,
    label: options.label ?? null,
    keywords: options.keywords ?? [],
    synopsis: options.synopsis ?? '',
    notes: options.notes ?? '',
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    createdAt: created,
    updatedAt: created,
  };
}

/** Add a document node plus its record. */
export function addDocument(state: ProjectState, options: AddDocumentOptions): TreeNode {
  const node = newNode(state, options, options.type ?? 'document');
  const { id } = node;
  const body = options.body ?? '';
  // Checked before the node is added, so a refused document leaves nothing behind (asset-removals.ts).
  refuseReferenceToRemoval(state, '', body);
  state.manifest.tree.push(node);
  const revision = state.revisionFloors?.has(id) ? getRevisionFloor(state, id) + 1 : 0;
  state.documents.set(id, { id, body, revision });
  // A new document has a count from birth, but no stamp: the undo of `binder.create` is an inverse that cannot restore
  // `computedAt` (exit-gate.test.ts §5.1).
  putBodyCount(state, id, body);
  return node;
}

/** Add a node that holds no body (a folder, or a shot): it has no file in `docs/` and no record. */
export function addNode(state: ProjectState, options: AddNodeOptions): TreeNode {
  const { parentId, title, kind, now, id } = options;
  const node = newNode(state, { parentId, title, kind, now, id }, options.type ?? 'folder');
  state.manifest.tree.push(node);
  return node;
}

/** Add a folder node (structure only — folders have no file in `docs/`). */
export function addFolder(state: ProjectState, options: Omit<AddNodeOptions, 'type' | 'kind'>): TreeNode {
  return addNode(state, { ...options, type: 'folder' });
}

/**
 * One node as it left the tree, plus what a restore needs: `index` is its position in `manifest.tree`, kept only to give
 * a restore the removed set's relative order, and `record` is the body it owned.
 */
export interface RemovedNode {
  readonly node: TreeNode;
  readonly index: number;
  readonly record: DocumentRecord | undefined;
}

/**
 * Remove a node, its whole subtree, the removed documents' body records and their word counts — the store's only
 * node-removing primitive, so no caller drops a tree entry and forgets the record behind it. Descendants are collected to
 * a fixed point, since the tree is flat and parent-referenced. A fixed root is refused here, where the tree is mutated.
 */
export function removeNode(state: ProjectState, id: string): RemovedNode[] {
  if (isFixedRoot(id)) throw new Error(`"${id}" is a fixed root and cannot be deleted`);
  if (!nodeById(state, id)) throw new Error(`no node "${id}"`);

  const doomed = new Set<string>([id]);
  const tree = state.manifest.tree;
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of tree) {
      if (doomed.has(node.id)) continue;
      if (node.parentId !== null && doomed.has(node.parentId)) {
        doomed.add(node.id);
        grew = true;
      }
    }
  }

  const removed: RemovedNode[] = [];
  const kept: TreeNode[] = [];
  tree.forEach((node, index) => {
    if (!doomed.has(node.id)) kept.push(node);
    else removed.push({ node, index, record: isBodyType(node.type) ? state.documents.get(node.id) : undefined });
  });

  for (const entry of removed) {
    if (entry.record !== undefined) removeDocument(state, entry.node.id);
    // An id the tree no longer holds keeps no count, or the undo of a create could not restore the manifest exactly.
    delete state.manifest.derived.wordCounts[entry.node.id];
  }
  state.manifest.tree = kept;
  return removed;
}

/**
 * Reparent or reorder a node. A structure operation: §2's contract is that it does not bump `updatedAt`, and the body's
 * revision is untouched too.
 */
export function moveNode(
  state: ProjectState,
  id: string,
  target: { parentId: string; order?: number },
): void {
  const node = nodeById(state, id);
  if (!node) throw new Error(`no node "${id}"`);
  if (node.id === 'root') throw new Error('the root cannot be moved');
  node.parentId = target.parentId;
  node.order = target.order ?? nextSiblingOrder(state.manifest.tree, target.parentId);
}

/**
 * A node's position among its siblings — the value `binder.move`'s `index` is in. Orders are gap-encoded and not
 * renumbered by a move, so a position, not an order, is what an inverse move can carry.
 */
export function siblingIndex(state: ProjectState, parentId: string | null, id: string): number {
  return state.manifest.tree
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.order - b.order)
    .findIndex((n) => n.id === id);
}

/**
 * The `order` that puts a node at `index` among `parentId`'s children, with `movingId` left out of the sibling set — §2's
 * gap encoding (`siblingOrderInTree` in the bus, which the timeline batch's projection shares).
 */
export function siblingOrderAt(
  state: ProjectState,
  parentId: string,
  index: number,
  movingId?: string,
): number {
  return siblingOrderInTree(state.manifest.tree, parentId, index, movingId);
}
