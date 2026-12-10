/**
 * The core command descriptors — [command-bus.md §9](docs/architecture/command-bus.md): the binder rows, `project.deleteNode` and the
 * MCP floor here, and the rest of the core set re-exported from their modules, so `commands` (index.ts) names every one. These are
 * `validate` only: every project apply is the store's (§1), and `registry.ts`'s `resolveCommand` refuses a name with none.
 *
 * | Limit | Source |
 * |---|---|
 * | synopsis ≤ 2000, notes ≤ 50 000, keywords ≤ 32 × 64 chars | project-format §2 |
 * | `notes.append` text ≤ 2000 chars | agent-harness §3 row 6 |
 * | codex: ≤ 20 ops/batch, name ≤ 120, aliases ≤ 10 × 1–64, description ≤ 2000 | codex.md §7 / §2 |
 * | fixed roots are reserved and not deletable | project-format §2 |
 * | cycle check + manuscript-root invariant, in `validate` | command-bus §9 `binder.move` |
 */

import { err, ok, type CommandError, type Result } from './result.js';
import { PUBLISH_FIELD_NAMES, SCENE_STYLES } from './command.js';
import type {
  McpInvokeParams,
  McpReadResourceParams,
  BinderCreateParams,
  BinderMoveParams,
  BinderRenameParams,
  BinderSetMetaParams,
  BinderSetPublishParams,
  BinderSetSynopsisParams,
  PublishPatch,
  CommandDescriptor,
  MetaPatch,
  ProjectDeleteNodeParams,
  ValidationNode,
} from './command.js';
import {
  changesNothing,
  cycleError,
  invalid,
  isContainer,
  isDescendantOf,
  isFixedRootId,
  isRecord,
  limitExceeded,
  need,
  optionalNonBlankString,
  optionalNullableString,
  requireInteger,
  requireNode,
  refusing,
  requireDeclaredParams,
  requireNonBlankString,
  requireString,
  requireStringArray,
  showValue,
  unknownTerm,
} from './params.js';
import { COMIC_SCRIPT_KIND, isComicFolder } from './descriptors-comic.js';
import { PUBLISH_TAGS_MAX, PUBLISH_TEXT_MAX, isPublishCanonical, isPublishInstant, isPublishSlug } from './descriptors-publish.js';
import { isStoryboardFolder } from './descriptors-storyboard.js';
import { KEYWORDS_MAX, KEYWORD_CHARS_MAX } from './descriptors-codex.js';

export { isPublishInstant, isPublishSlug, isPublishCanonical, publishFieldValueOk } from './descriptors-publish.js';
export {
  KEYWORDS_MAX,
  KEYWORD_CHARS_MAX,
  CODEX_NAME_MAX,
  CODEX_ALIASES_MAX,
  CODEX_ALIAS_CHARS_MAX,
  CODEX_DESCRIPTION_MAX,
  CODEX_EXCLUDE_MAX,
  CODEX_EXCLUDE_CHARS_MAX,
  CODEX_SOURCES_MAX,
  CODEX_SOURCE_QUOTE_MAX,
  CODEX_VISUAL_REFS_MAX,
  codexUpsert,
  codexAttach,
} from './descriptors-codex.js';
export { NOTES_MAX, notesSet, notesAppend, docWrite, editorInsert, editorReplaceRange } from './descriptors-body.js';
export { EXPORT_FORMATS, exportCompile, exportCompileSelection } from './descriptors-export.js';
export { storyboardCreate, shotCreate, shotSetMeta } from './descriptors-storyboard.js';
export { viewSetSelection, viewSetActiveDoc, viewSetScroll, viewSetExpanded, viewSetCorkboardScope } from './view.js';
export { coherenceSetSceneMeta, coherenceSetFindingStatus } from './descriptors-coherence.js';

/** project-format.md §2's synopsis limit, exported because the store's manifest validator quotes it. */
export const SYNOPSIS_MAX = 2000;
const PATCH_KEYS = ['status', 'label', 'keywords_add', 'keywords_remove', 'style'];

/** agent-harness §3 row 5: an invalid status/label "lists vocabulary". */
function vocabularyHint(kind: 'status' | 'label', valid: readonly string[]): string {
  return valid.length === 0
    ? `this project defines no ${kind} vocabulary yet — add one in Settings, or omit ${kind}`
    : `valid ${kind} ids: ${valid.join(', ')}`;
}

/** The resulting keywords, deduped case-insensitively (project-format §2); removing an absent one is not an error (agent-harness §3). */
function resultingKeywords(node: ValidationNode, patch: MetaPatch): string[] {
  const removed = new Set((patch.keywords_remove ?? []).map((k) => k.toLowerCase()));
  const kept = node.keywords.filter((k) => !removed.has(k.toLowerCase()));
  const seen = new Set(kept.map((k) => k.toLowerCase()));
  for (const keyword of patch.keywords_add ?? []) {
    const key = keyword.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      kept.push(keyword);
    }
  }
  return kept;
}

function checkKeywordPatch(node: ValidationNode, patch: MetaPatch): Result<MetaPatch, CommandError> {
  const add = requireStringArray({ keywords_add: patch.keywords_add ?? [] }, 'keywords_add');
  if (!add.ok) return add;
  const remove = requireStringArray({ keywords_remove: patch.keywords_remove ?? [] }, 'keywords_remove');
  if (!remove.ok) return remove;

  for (const [i, keyword] of add.value.entries()) {
    if ([...keyword].length > KEYWORD_CHARS_MAX) {
      return limitExceeded(
        `params.patch.keywords_add[${i}] is ${[...keyword].length} characters, limit ${KEYWORD_CHARS_MAX}`,
        `shorten the keyword to ${KEYWORD_CHARS_MAX} characters`,
        `patch.keywords_add[${i}]`,
      );
    }
  }
  const resulting = resultingKeywords(node, patch);
  if (resulting.length > KEYWORDS_MAX) {
    return limitExceeded(
      `node "${node.id}" would hold ${resulting.length} keywords, limit ${KEYWORDS_MAX}`,
      `remove ${resulting.length - KEYWORDS_MAX} keyword(s) first, or send them as a second call`,
      'patch.keywords_add',
    );
  }
  return ok(patch);
}

// §9 — binder

export const binderCreate: CommandDescriptor<BinderCreateParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.create', params));
    const parent = need(requireNode(snapshot, p, 'parentId'));
    // The tree root is the project, not a node in the view (ui-modules §2.1): a child placed directly under it is a
    // node the binder can never show, so it is refused here rather than created invisible (gap root-parent-invisible-nodes).
    if (parent.id === 'root') {
      return invalid(
        'the project root is not a place for a node: the binder shows only the manuscript and research, so a node made here would never appear',
        'create the node under "manuscript" or "research", or under a folder inside one of them',
        'parentId',
      );
    }
    if (!isContainer(parent)) {
      return invalid(
        `parent "${parent.id}" is a ${parent.type} and cannot hold children`,
        'only folders hold children — use binder.create with a folder parentId',
        'parentId',
      );
    }
    const type = need(requireString(p, 'type'));
    if (!(BINDER_CREATE_TYPES as readonly string[]).includes(type)) {
      return invalid(
        `params.type must be "folder", "document", "shot", "dialogue" or "comic-page", got "${type}"`,
        'folder and document are the prose types; shot, dialogue and comic-page are the media-track types (storyboard.md, dialogue-narrative.md, comics.md)',
        'type',
      );
    }
    const kind = need(optionalNonBlankString(p, 'kind', {
      blankHint: 'omit kind for a plain node of this type',
    }));
    const paired = pairCreateKind(type, kind);
    if (!paired.ok) return invalid(paired.message, paired.hint, 'kind');
    // A shot is a card in a storyboard, and only a storyboard folder holds one (storyboard.md §2.1).
    if (type === 'shot' && !isStoryboardFolder(parent)) {
      return invalid(
        `a shot must sit in a storyboard folder, and "${parent.id}" is not one`,
        'create a storyboard folder first (binder.create with type "folder" and kind "storyboard"), and create the shot inside it',
        'parentId',
      );
    }
    // The other direction: a storyboard folder holds shots and nothing else, so a scene, folder or dialogue is refused in one.
    if (type !== 'shot' && isStoryboardFolder(parent)) {
      return invalid(
        `"${parent.id}" is a storyboard, and a storyboard holds only shots, so a ${type} cannot be made in it`,
        'make the node beside the storyboard, under the same parent, and keep the storyboard for its shots',
        'parentId',
      );
    }
    const comicPlacement = comicPlacementRefusal(type, paired.kind, parent);
    if (comicPlacement !== undefined) return invalid(comicPlacement.message, comicPlacement.hint, 'parentId');
    // The chapter rule: a manuscript child is a chapter, so a new document
    // or dialogue is not made directly under the manuscript. The sentence is the binder's own (binder-model.ts `dropRefusalText`).
    // Only a new one is refused: a chapterless document an older project holds still loads, and moves, since an undo of its move into a
    // chapter must be able to put it back.
    if (parent.id === MANUSCRIPT_ID && (type === 'document' || type === 'dialogue')) {
      return invalid(
        type === 'document'
          ? CHAPTERLESS_DOCUMENT_REFUSAL
          : 'A dialogue goes inside a chapter, not directly under the manuscript.',
        'create a chapter first (binder.create with type "folder" under "manuscript"), then create it inside that chapter',
        'parentId',
      );
    }
    const title = need(requireNonBlankString(p, 'title'));
    return ok({
      parentId: parent.id,
      type: type as BinderCreateParams['type'],
      title,
      ...(paired.kind === undefined ? {} : { kind: paired.kind }),
    });
  }),
};

/**
 * The comic book's placement rules (comics.md §2), the same in both directions and checked by both binder commands: a page sits in a
 * comic book, and a book holds its pages and its script and nothing else. `type` and `kind` are the node's own; a script is a
 * `document` of kind `comic-script`.
 */
function comicPlacementRefusal(
  type: string,
  kind: string | undefined,
  parent: ValidationNode,
): { message: string; hint: string } | undefined {
  if (type === 'comic-page') {
    if (isComicFolder(parent)) return undefined;
    return {
      message: `a comic page must sit in a comic book, and "${parent.id}" is not one`,
      hint: 'create a comic book first (comic.createBook), and create the page inside it',
    };
  }
  if (isComicFolder(parent) && !(type === 'document' && kind === COMIC_SCRIPT_KIND)) {
    return {
      message: `"${parent.id}" is a comic book, and a comic book holds only its pages and its script, so a ${type} cannot be made in it`,
      hint: 'make the node beside the comic book, under the same parent',
    };
  }
  return undefined;
}

/** The manuscript root's fixed id (project-format §2). */
const MANUSCRIPT_ID = 'manuscript';

/**
 * The refusal of a new document directly under the manuscript, in the binder's words (apps/desktop binder-model.ts `dropRefusalText`
 * `chapterless`), so the bus, the binder's buttons and a drop all say the same sentence.
 */
export const CHAPTERLESS_DOCUMENT_REFUSAL = 'A document goes inside a chapter, not directly under the manuscript.';

/** The node types `binder.create` takes: the two prose types, and the two media types (screenplay, branching dialogue, storyboard). */
const BINDER_CREATE_TYPES = ['folder', 'document', 'shot', 'dialogue', 'comic-page'] as const;

/**
 * The kind a create carries, paired with its type. A dialogue container always carries `branching` (its graph-view
 * marker, dialogue-narrative.md §2.1), so an omitted kind is filled in rather than left for the store to guess.
 */
function pairCreateKind(
  type: string,
  kind: string | undefined,
): { ok: true; kind?: NonNullable<BinderCreateParams['kind']> } | { ok: false; message: string; hint: string } {
  // A show folder holds the episodes of a podcast, a series or a channel, and an `av-script` document is one episode (av-script.md §2).
  const allowed: Readonly<Record<string, readonly string[]>> = {
    folder: ['storyboard', 'show'],
    document: ['screenplay', 'av-script', 'comic-script'],
    dialogue: ['branching'],
    shot: [],
    'comic-page': [],
  };
  const choices = allowed[type] ?? [];
  if (kind === undefined) {
    return type === 'dialogue' ? { ok: true, kind: 'branching' } : { ok: true };
  }
  if (!choices.includes(kind)) {
    return {
      ok: false,
      message: `kind "${kind}" does not go with type "${type}"`,
      hint:
        choices.length === 0
          ? `a ${type} takes no kind — its type is its kind; omit kind`
          : `a ${type} takes ${choices.map((c) => `"${c}"`).join(' or ')}, or no kind at all`,
    };
  }
  return { ok: true, kind: kind as NonNullable<BinderCreateParams['kind']> };
}

export const binderMove: CommandDescriptor<BinderMoveParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.move', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    // §9: "manuscript-root invariant" — the binder's fixed tier does not move.
    if (isFixedRootId(node.id)) {
      return invalid(
        `"${node.id}" is a fixed root and cannot be moved (agent-harness §3: "manuscript stays root")`,
        'move the nodes inside the fixed roots instead — the root, manuscript and research tier is reserved',
        'nodeId',
      );
    }
    const parent = need(requireNode(snapshot, p, 'newParentId'));
    // The same refusal binder.create gives: a node moved under the root is one the binder never shows.
    if (parent.id === 'root') {
      return invalid(
        'the project root is not a place for a node: the binder shows only the manuscript and research, so a node moved here would vanish from view',
        'move the node under "manuscript" or "research", or under a folder inside one of them',
        'newParentId',
      );
    }
    if (!isContainer(parent)) {
      return invalid(
        `new parent "${parent.id}" is a ${parent.type} and cannot hold children`,
        'move into a folder or the manuscript, not into a document',
        'newParentId',
      );
    }
    // The placement rules binder.create checks, applied to a move (storyboard.md §2.1): a shot moves into a storyboard
    // folder and nowhere else, and a storyboard folder takes shots only. A reorder inside the board passes both.
    if (node.type === 'shot' && !isStoryboardFolder(parent)) {
      return invalid(
        `a shot must sit in a storyboard folder, and "${parent.id}" is not one`,
        'move the shot into a storyboard folder, or leave it where it is',
        'newParentId',
      );
    }
    if (node.type !== 'shot' && isStoryboardFolder(parent)) {
      return invalid(
        `"${parent.id}" is a storyboard, and a storyboard holds only shots, so "${node.id}" (a ${node.type}) cannot move into it`,
        'move it beside the storyboard instead, and keep the storyboard for its shots',
        'newParentId',
      );
    }
    // The comic book's rules (comics.md §2): a page stays in a book, and a book takes pages and its script only. A book itself
    // does not move into a book. The kind a moved node carries is its own, so a script moves in by being a comic-script document.
    if (node.type === 'comic-page' && !isComicFolder(parent)) {
      return invalid(
        `a comic page must sit in a comic book, and "${parent.id}" is not one`,
        'move the page into a comic book, or leave it where it is',
        'newParentId',
      );
    }
    if (isComicFolder(parent) && node.type !== 'comic-page' && !(node.type === 'document' && node.kind === COMIC_SCRIPT_KIND)) {
      return invalid(
        `"${parent.id}" is a comic book, and a comic book holds only its pages and its script, so "${node.id}" (a ${node.type}) cannot move into it`,
        'move it beside the comic book instead',
        'newParentId',
      );
    }
    // The index counts the siblings without the moved node, as the store's `siblingOrderAt` does; a position past the last is clamped,
    // so the apply, the result and the digest name where the node lands.
    const siblings = snapshot.manifest.tree.filter(
      (sibling) => sibling.parentId === parent.id && sibling.id !== node.id,
    );
    const index = need(requireInteger(p, 'index', { min: 0 }));
    const position = Math.min(index, siblings.length);
    // §9: "Cycle check ... in validate". A move into the node itself or into any
    // of its own descendants would detach the subtree from the tree.
    if (isDescendantOf(snapshot, parent.id, node.id)) {
      return cycleError(
        `cannot move "${node.id}" into "${parent.id}", which is itself or a descendant of it`,
        'move the node to a sibling branch, or move the descendant out first',
        'newParentId',
      );
    }
    return ok({ nodeId: node.id, newParentId: parent.id, index: position });
  }),
};

export const binderRename: CommandDescriptor<BinderRenameParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  // The two section roots cannot be renamed: ui-modules §2.3 says "Manuscript/research roots cannot be moved, renamed,
  // or deleted", and the binder shows them under those names. The bus refuses it too, so an agent's restructure rename
  // (agent-harness §9) cannot give a section a name the writer never sees (gap fixed-section-roots-renamable-on-bus).
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.rename', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    if (node.id === 'manuscript' || node.id === 'research') {
      return invalid(
        `"${node.id}" is a section root and cannot be renamed (ui-modules §2.3)`,
        'rename the chapters, scenes or notes inside it instead; the two section names are fixed',
        'nodeId',
      );
    }
    const title = need(requireNonBlankString(p, 'title'));
    return ok({ nodeId: node.id, title });
  }),
};

export const binderSetMeta: CommandDescriptor<BinderSetMetaParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  // §9: "Vocabulary-validated."
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.setMeta', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    const patch = p['patch'];
    if (!isRecord(patch)) {
      return invalid(
        `params.patch must be an object, got ${patch === undefined ? 'nothing' : typeof patch}`,
        `pass a patch with any of: ${PATCH_KEYS.join(', ')}`,
        'patch',
      );
    }
    for (const key of Object.keys(patch)) {
      if (!(PATCH_KEYS as string[]).includes(key)) {
        return invalid(
          `params.patch.${key} is not a patch field`,
          `a patch carries only: ${PATCH_KEYS.join(', ')}`,
          `patch.${key}`,
        );
      }
    }
    const status = need(optionalNullableString(patch, 'status'));
    if (status !== undefined && status !== null) {
      const valid = snapshot.manifest.vocabulary.statuses.map((s) => s.id);
      if (!valid.includes(status)) {
        return unknownTerm(
          'status',
          `"${status}" is not a status in this project's vocabulary`,
          vocabularyHint('status', valid),
          'patch.status',
        );
      }
    }
    const label = need(optionalNullableString(patch, 'label'));
    if (label !== undefined && label !== null) {
      const valid = snapshot.manifest.vocabulary.labels.map((l) => l.id);
      if (!valid.includes(label)) {
        return unknownTerm(
          'label',
          `"${label}" is not a label in this project's vocabulary`,
          vocabularyHint('label', valid),
          'patch.label',
        );
      }
    }
    const style = need(optionalNullableString(patch, 'style'));
    if (style !== undefined && style !== null && !(SCENE_STYLES as readonly string[]).includes(style)) {
      return invalid(
        `"${style}" is not a scene style`,
        `pass one of: ${SCENE_STYLES.join(', ')}, or null to clear it`,
        'patch.style',
      );
    }
    if (style !== undefined && node.type !== 'document') {
      return invalid(
        `"${node.title}" is a ${node.type}, and only a document has a scene style`,
        'name a document, or leave style out of the patch',
        'patch.style',
      );
    }
    const typed: MetaPatch = {};
    if (status !== undefined) typed.status = status;
    if (label !== undefined) typed.label = label;
    if (style !== undefined) typed.style = style;
    if (patch['keywords_add'] !== undefined) typed.keywords_add = patch['keywords_add'] as string[];
    if (patch['keywords_remove'] !== undefined) {
      typed.keywords_remove = patch['keywords_remove'] as string[];
    }
    need(checkKeywordPatch(node, typed));
    // A patch with no field asks for nothing and is refused; a patch whose fields already hold their values stays accepted (agent-harness §3).
    if (Object.keys(typed).length === 0) {
      return changesNothing('the patch names no field to write, so it asks for nothing to change', `name at least one of: ${PATCH_KEYS.join(', ')}`, 'patch');
    }
    return ok({ nodeId: node.id, patch: typed });
  }),
};

export const binderSetSynopsis: CommandDescriptor<BinderSetSynopsisParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.setSynopsis', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    const synopsis = need(requireString(p, 'synopsis', SYNOPSIS_MAX));
    return ok({ nodeId: node.id, synopsis });
  }),
};

/** `binder.setPublish` (web-publishing.md §2): a patch validated as a whole; a key sets, `null` clears, a left-out key is untouched. */
export const binderSetPublish: CommandDescriptor<BinderSetPublishParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('binder.setPublish', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    if (node.type !== 'document') {
      return invalid(
        `"${node.title}" is a ${node.type}, and only a document carries publish metadata`,
        'name a document node',
        'nodeId',
      );
    }
    const patch = p['patch'];
    if (!isRecord(patch)) {
      return invalid(
        `params.patch must be an object, got ${patch === undefined ? 'nothing' : typeof patch}`,
        `pass a patch with any of: ${PUBLISH_FIELD_NAMES.join(', ')}`,
        'patch',
      );
    }
    for (const key of Object.keys(patch)) {
      if (!(PUBLISH_FIELD_NAMES as readonly string[]).includes(key)) {
        return invalid(
          `params.patch.${key} is not a publish field`,
          `a patch carries only: ${PUBLISH_FIELD_NAMES.join(', ')}`,
          `patch.${key}`,
        );
      }
    }
    const typed: PublishPatch = {};
    for (const key of ['slug', 'publishedAt', 'canonical', 'description', 'layout'] as const) {
      const field = need(optionalNullableString(patch, key, PUBLISH_TEXT_MAX));
      if (field !== undefined) typed[key] = field;
    }
    if (typeof typed.slug === 'string' && !isPublishSlug(typed.slug)) {
      return invalid(
        `"${typed.slug}" is not a slug: a slug is one address segment a file is named for, so it cannot be empty, hold a character a file name forbids (\`< > : " / \\ | ? *\` or a control character), start or end with a space, end with a dot, run of spaces, pass 120 characters, or start as a device name like "CON"`,
        'type a slug like "first-post", or null to clear it',
        'patch.slug',
      );
    }
    if (typeof typed.publishedAt === 'string' && !isPublishInstant(typed.publishedAt)) {
      return invalid(
        `"${typed.publishedAt}" is not an RFC 3339 instant`,
        'type a full timestamp like "2026-11-15T12:00:00Z", or null to clear the date',
        'patch.publishedAt',
      );
    }
    if (typeof typed.canonical === 'string' && !isPublishCanonical(typed.canonical)) {
      return invalid(
        `"${typed.canonical}" is not an absolute https address`,
        'type the full address without credentials, like "https://example.com/post", or null to clear it',
        'patch.canonical',
      );
    }
    if (patch['tags'] !== undefined) {
      if (patch['tags'] === null) {
        typed.tags = null;
      } else {
        const tags = need(requireStringArray(patch, 'tags', { maxItems: PUBLISH_TAGS_MAX }));
        typed.tags = tags;
      }
    }
    // The same shape refusal as `binder.setMeta`: a patch naming no field asks for nothing at all.
    if (Object.keys(typed).length === 0) {
      return changesNothing(
        'the patch names no field to write, so it asks for nothing to change',
        `name at least one of: ${PUBLISH_FIELD_NAMES.join(', ')}`,
        'patch',
      );
    }
    return ok({ nodeId: node.id, patch: typed });
  }),
};

export const projectDeleteNode: CommandDescriptor<ProjectDeleteNodeParams> = {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('project.deleteNode', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    // project-format §2: "Reserved ids: root, manuscript, research (fixed roots,
    // not deletable)". The agentRisk `never` above is the gate; this is the
    // format invariant, and it holds for the user path too.
    if (isFixedRootId(node.id)) {
      return invalid(
        `"${node.id}" is a fixed root and cannot be deleted (project-format §2)`,
        'delete the nodes inside it instead — the root, manuscript and research tier is reserved',
        'nodeId',
      );
    }
    return ok({ nodeId: node.id });
  }),
};

/**
 * `mcp.invoke` (extensibility.md §6): the bus's floor, which the store registry replaces with `@caotang/mcp-client`'s descriptor. Its risk
 * is per call and never `write-auto` (extensibility §4 rule 2).
 */
export const mcpInvoke: CommandDescriptor<McpInvokeParams> = {
  mutates: 'none',
  agentRisk: 'write-confirm',
  undo: 'none',
  activitySource: 'mcp',
  // Its apply awaits the server, so the synchronous bus refuses it and `executeAsync` runs it (command-bus §3).
  asyncApply: true,
  agentRiskOf: (normalized) =>
    typeof normalized === 'object' && normalized !== null && (normalized as { readonly risk?: unknown }).risk === 'read-auto'
      ? 'read'
      : 'write-confirm',
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('mcp.invoke', params));
    // The closed key set is all this floor checks. Its shape is the client's to check (see the header).
    return ok(p as unknown as McpInvokeParams);
  }),
};

/**
 * `mcp.readResource` (extensibility.md §6, §4 rule 8): the bus's floor, which the store registry replaces with the client's descriptor.
 * The closed key set, the literal `pickedBy: 'writer'` and `agentRisk: 'never'` are what no replacement may lose.
 */
export const mcpReadResource: CommandDescriptor<McpReadResourceParams> = {
  mutates: 'none',
  agentRisk: 'never',
  undo: 'none',
  activitySource: 'mcp',
  // The apply awaits the server, so the synchronous bus refuses it and `executeAsync` runs it (command-bus §3).
  asyncApply: true,
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('mcp.readResource', params));
    const serverKey = need(requireNonBlankString(p, 'serverKey', { maxChars: 64 }));
    const uri = need(requireNonBlankString(p, 'uri', { maxChars: 4096 }));
    if (p['pickedBy'] !== 'writer') {
      return err({
        code: 'permission-denied',
        message: `a resource is read only when the writer picks it: params.pickedBy must be 'writer', got ${showValue(p['pickedBy'])}`,
        target: 'pickedBy',
        correctiveHint: 'the agent cannot read a resource; ask the writer to attach it',
      });
    }
    const viaTemplate = need(optionalNonBlankString(p, 'viaTemplate', { maxChars: 4096 }));
    return ok({
      serverKey,
      uri,
      pickedBy: 'writer' as const,
      ...(viaTemplate === undefined ? {} : { viaTemplate }),
    });
  }),
};
