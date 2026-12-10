/** The storyboard's three shot commands (storyboard.md §2.1, §3.1), validated against the snapshot's tree. */

import { ok, type CommandError, type Result } from './result.js';
import type {
  ShotCreateCommandParams,
  ShotSetMetaCommandParams,
  StoryboardCreateCommandParams,
  CommandDescriptor,
  ValidationNode,
  ValidationSnapshot,
} from './command.js';
import {
  HINT_READ_TREE,
  findNode,
  invalid,
  isContainer,
  isRecord,
  need,
  notFound,
  requireInteger,
  refusing,
  requireDeclaredParams,
  requireNonBlankString,
} from './params.js';

/** A node id (project-format §2), which is also a file name, so the store refuses a manifest holding another shape. */
const NODE_ID_PATTERN = /^n_[0-9A-HJKMNP-TV-Z]{10}$/;

/** A storyboard folder, which holds shots and nothing else (storyboard.md §2.1). */
export function isStoryboardFolder(node: ValidationNode): boolean {
  return node.type === 'folder' && node.kind === 'storyboard';
}

/** The id a create mints: the shape the loader accepts, checked whatever the tree holds, and not taken already. */
function requireNewNodeId(
  snapshot: ValidationSnapshot,
  params: Record<string, unknown>,
): Result<string, CommandError> {
  const id = requireNonBlankString(params, 'id');
  if (!id.ok) return id;
  if (!NODE_ID_PATTERN.test(id.value)) {
    return invalid(
      `"${id.value}" is not a node id`,
      'a node id is "n_" and ten Crockford base32 characters',
      'id',
    );
  }
  if (snapshot.manifest.tree.some((node) => node.id === id.value)) {
    return invalid(
      `the tree already holds a node with id "${id.value}"`,
      'mint a fresh id for the node being created',
      'id',
    );
  }
  return ok(id.value);
}

/**
 * The node the id names, or a refusal naming the id that is not there.
 */
function requireNodeInTree(
  snapshot: ValidationSnapshot,
  id: string,
): Result<ValidationNode, CommandError> {
  const node = findNode(snapshot, id);
  if (node === undefined) return notFound(`no node with id "${id}"`, HINT_READ_TREE, id);
  return ok(node);
}

/**
 * `storyboard.create`, `shot.create` and `shot.setMeta` (storyboard.md §3.1) read the snapshot's tree for the state each depends on;
 * a snapshot with no manifest fails loudly rather than standing the checks down. The since-the-plan guards run in the store's apply.
 */
export const storyboardCreate: CommandDescriptor<StoryboardCreateCommandParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('storyboard.create', params));
    const id = need(requireNewNodeId(snapshot, p));
    const parentId = need(requireNonBlankString(p, 'parentId'));
    const parent = need(requireNodeInTree(snapshot, parentId));
    // binder.create's placement rules: never under the root, only in a container, never in a storyboard.
    if (parent.id === 'root') {
      return invalid(
        'the project root is not a place for a node: the binder shows only the manuscript and research, so a storyboard made here would never appear',
        'create the storyboard under "manuscript" or "research", or under a folder inside one of them',
        'parentId',
      );
    }
    if (!isContainer(parent)) {
      return invalid(
        `parent "${parent.id}" is a ${parent.type} and cannot hold children`,
        'only folders hold children — name a folder, or create one with binder.create first',
        'parentId',
      );
    }
    if (isStoryboardFolder(parent)) {
      return invalid(
        `"${parent.id}" is a storyboard, and a storyboard holds only shots, so another storyboard cannot be made in it`,
        'make the new board beside the other one, under the same parent',
        'parentId',
      );
    }
    const title = need(requireNonBlankString(p, 'title'));
    const scene = isRecord(p['scene']) ? p['scene'] : undefined;
    if (scene === undefined) {
      return invalid('scene must name the scene the plan was made against: its id, its parentId and its revision', undefined, 'scene');
    }
    const sceneId = need(requireNonBlankString(scene, 'id'));
    const sceneParent = need(requireNonBlankString(scene, 'parentId'));
    const revision = need(requireInteger(scene, 'revision', { min: 0 }));
    return ok({
      id,
      parentId,
      title,
      scene: { id: sceneId, parentId: sceneParent, revision },
    });
  }),
};

export const shotCreate: CommandDescriptor<ShotCreateCommandParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('shot.create', params));
    const id = need(requireNewNodeId(snapshot, p));
    const parentId = need(requireNonBlankString(p, 'parentId'));
    const parent = need(requireNodeInTree(snapshot, parentId));
    // The placement rule of storyboard.md §2.1, as `binder.move` states it: a shot
    // sits in a storyboard folder.
    if (!isStoryboardFolder(parent)) {
      return invalid(
        `"${parent.id}" is not a storyboard folder, and a shot lives in one`,
        'name the storyboard folder the shot belongs to',
        'parentId',
      );
    }
    const title = need(requireNonBlankString(p, 'title'));
    if (!isRecord(p['stored'])) return invalid('stored must be the shot’s metadata object', undefined, 'stored');
    return ok({ id, parentId, title, stored: p['stored'] });
  }),
};

export const shotSetMeta: CommandDescriptor<ShotSetMetaCommandParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('shot.setMeta', params));
    const nodeId = need(requireNonBlankString(p, 'nodeId'));
    const node = need(requireNodeInTree(snapshot, nodeId));
    if (node.type !== 'shot') {
      return invalid(
        `"${node.id}" is a ${node.type}, and only a shot holds these settings`,
        'choose the shot whose details to change',
        'nodeId',
      );
    }
    const stored = p['stored'];
    if (stored !== null && !isRecord(stored)) return invalid('stored must be the whole shot metadata object, or null to remove it', undefined, 'stored');
    if (!Object.prototype.hasOwnProperty.call(p, 'expect')) {
      return invalid('expect must be the stored value the plan read, or null when the shot had none', undefined, 'expect');
    }
    return ok({ nodeId, stored: stored as Record<string, unknown> | null, expect: p['expect'] });
  }),
};
