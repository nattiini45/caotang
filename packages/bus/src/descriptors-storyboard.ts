/**
 * The storyboard's three shot commands (storyboard.md §2.1, §3.1), validated against the snapshot's tree.
 *
 * The descriptors validate closed key sets, shapes and the tree state each command depends on — the folder a
 * storyboard lands in, the storyboard folder a shot lands in, the shot a metadata change names, and the id each
 * create mints. The applies and the guards that depend on what changed since the plan was made are the store's.
 */

import { ok, type CommandError, type Result } from './result.js';
import type {
  ShotCreateCommandParams,
  ShotSetMetaCommandParams,
  StoryboardCreateCommandParams,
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
  defineCommand,
  requireNonBlankString,
} from './params.js';

/**
 * The shape of a node id (project-format §2: `n_` and ten Crockford base32 chars). A node id is also a
 * filename, so the shape is a load-time contract: the store refuses a manifest that carries another shape.
 */
const NODE_ID_PATTERN = /^n_[0-9A-HJKMNP-TV-Z]{10}$/;

/**
 * A storyboard folder: a folder marked `kind: 'storyboard'`, which holds shots (storyboard.md §2.1). The placement rule
 * is the same in both directions and both binder commands check it: a shot sits in one, and one takes nothing else. A
 * scene left in a board is listed in the binder and never drawn on it, because the board draws only its shots.
 */
export function isStoryboardFolder(node: ValidationNode): boolean {
  return node.type === 'folder' && node.kind === 'storyboard';
}

/**
 * The id a create mints, checked against the project the command is about: the
 * shape the loader accepts, and an id no node holds already.
 *
 * The shape is project-format §2's (`n_` and ten Crockford base32 chars), and a
 * node id is also a filename — so an id of another shape is a project that will
 * not load again. **The shape test is stateless input validation**: it describes
 * what the caller supplied, not what the project holds, so it runs
 * unconditionally — an id the loader would refuse on the next open is refused
 * here whatever the tree looks like. Only the taken check reads the tree: an id
 * the tree already holds is a node the create cannot take, and the plan can
 * refuse it before the apply does.
 */
function requireNewNodeId(
  snapshot: ValidationSnapshot,
  params: Record<string, unknown>,
): Result<string, CommandError> {
  const id = need(requireNonBlankString(params, 'id'));
  if (!NODE_ID_PATTERN.test(id)) {
    return invalid(`"${id}" is not a node id`, 'a node id is "n_" and ten Crockford base32 characters', 'id');
  }
  if (snapshot.manifest.tree.some((node) => node.id === id)) {
    return invalid(`the tree already holds a node with id "${id}"`, 'mint a fresh id for the node being created', 'id');
  }
  return ok(id);
}

/**
 * The node the id names, or a refusal naming the id that is not there.
 */
function requireNodeInTree(snapshot: ValidationSnapshot, params: Record<string, unknown>, key: string): Result<ValidationNode, CommandError> {
  const id = need(requireNonBlankString(params, key));
  const node = findNode(snapshot, id);
  return node === undefined ? notFound(`no node with id "${id}"`, HINT_READ_TREE, id) : ok(node);
}

/**
 * `storyboard.create`, `shot.create` and `shot.setMeta` (storyboard.md §3.1). Each validates its closed key set and
 * its shape, and reads the snapshot for the state the command depends on: the folder the storyboard lands in, the
 * storyboard folder a shot lands in, the shot a metadata change names, and the id each create mints. The guards that
 * depend on what changed since the plan was made (a scene that moved, a shot whose metadata changed) run in the
 * apply, which the store registry supplies, because they read the storyboard module's own fields.
 *
 * These read `snapshot.manifest.tree` directly, like every other descriptor in this module. The manifest is a
 * required field of the snapshot, so a snapshot without one is a broken read seam — a partial projection, an adapter
 * defect — and not "no project state": it fails loudly here, the way `binder.move`'s sibling dereference does,
 * rather than silently standing every existence check down and letting a validated command fail mid-apply, which is
 * the §2 hole these checks exist to close.
 */
export const storyboardCreate = defineCommand<StoryboardCreateCommandParams>('storyboard.create', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  params: ['id', 'parentId', 'title', 'scene'],
  validate: (p, snapshot) => {
    const id = need(requireNewNodeId(snapshot, p));
    const parent = need(requireNodeInTree(snapshot, p, 'parentId'));
    // The placement rules binder.create enforces, enforced here too (gap
    // root-parent-invisible-nodes): a board under the project root is a node the
    // binder can never show, a non-container cannot hold one, and a storyboard
    // folder holds only shots. Existence alone would let a write-auto agent
    // command create an invisible or malformed board that apply — which checks
    // existence too, and nothing else — would happily land.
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
      parentId: parent.id,
      title,
      scene: { id: sceneId, parentId: sceneParent, revision },
    });
  },
});

export const shotCreate = defineCommand<ShotCreateCommandParams>('shot.create', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  params: ['id', 'parentId', 'title', 'stored'],
  validate: (p, snapshot) => {
    const id = need(requireNewNodeId(snapshot, p));
    const parent = need(requireNodeInTree(snapshot, p, 'parentId'));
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
    return ok({ id, parentId: parent.id, title, stored: p['stored'] });
  },
});

export const shotSetMeta = defineCommand<ShotSetMetaCommandParams>('shot.setMeta', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  params: ['nodeId', 'stored', 'expect'],
  validate: (p, snapshot) => {
    const node = need(requireNodeInTree(snapshot, p, 'nodeId'));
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
    return ok({ nodeId: node.id, stored: stored as Record<string, unknown> | null, expect: p['expect'] });
  },
});
