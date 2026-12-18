/**
 * The timeline batch's op shapes and their shape check ([timeline.md §4.3](docs/architecture/timeline.md)): the fields a
 * `meta`, `move`, `shift` and `picture-when` op accepts, `parseTimelineOps` (closed keys, 1 to `TIMELINE_OPS_MAX` ops, every
 * `expect` entry a patch needs; state is not read), and the shift fingerprint the tray and the projection share.
 *
 * **It reads no state**: the projection (`timeline-projection.ts`) validates a parsed batch against the snapshot, and
 * `opError`/`badOp` are exported so that module words its refusals the same `ops[i]` way. Re-exported from `timeline.ts`.
 */

import {
  DAY_OFFSET_LIMIT,
  isDayOffset,
  type DeclaredStoryPart,
  type TimelineModeName,
} from './coherence.js';
import { isRecord, requireNonBlankString, showValue } from './params.js';
import { err, ok, type CommandError, type Result } from './result.js';

/* ------------------------------------------------------------------ *
 * The op shapes
 * ------------------------------------------------------------------ */

/** The most ops one `timeline.apply` takes. */
export const TIMELINE_OPS_MAX = 200;

/** The most scenes one `shift` op moves. A series is one op, so this is a bound on the op's size and not on the batch. */
export const TIMELINE_SHIFT_NODES_MAX = 5000;

/** The `patch` keys of a `meta` op: the scene fields a timeline gesture changes, a closed subset of the scene patch. */
export const TIMELINE_META_PATCH_KEYS = ['dayOffset', 'durationDays', 'timelineMode', 'pov', 'storyPart', 'mainStory', 'after_add', 'after_remove'] as const;

/** The `expect` keys of a `meta` op. `after` is the whole before-array and guards both `after_add` and `after_remove`. */
export const TIMELINE_META_EXPECT_KEYS = ['dayOffset', 'durationDays', 'timelineMode', 'pov', 'storyPart', 'mainStory', 'after'] as const;

export type TimelineMetaPatch = {
  dayOffset?: number | null;
  durationDays?: number | null;
  timelineMode?: TimelineModeName;
  pov?: string | null;
  storyPart?: DeclaredStoryPart | null;
  /** timeline.md §2.3: `true` marks the node as main story inside a prologue or epilogue folder; `null` clears the mark. */
  mainStory?: true | null;
  after_add?: string[];
  after_remove?: string[];
};

/** The values the plan read. `null` means the field was absent; an `expect` entry the patch needs but does not carry is refused, not read as "no opinion". */
export type TimelineMetaExpect = {
  dayOffset?: number | null;
  durationDays?: number | null;
  timelineMode?: TimelineModeName | null;
  pov?: string | null;
  storyPart?: DeclaredStoryPart | null;
  mainStory?: true | null;
  after?: string[] | null;
};

/** A picture's day pin (timeline.md §9.1). */
export type TimelinePictureWhen = { dayOffset?: number; label?: string } | null;

export type TimelineOp =
  | { op: 'meta'; nodeId: string; patch: TimelineMetaPatch; expect: TimelineMetaExpect }
  | { op: 'move'; nodeId: string; newParentId: string; index: number; expect: { parentId: string; index: number } }
  | { op: 'shift'; delta: number; nodeIds: string[]; expect: { fingerprint: string } }
  | { op: 'picture-when'; linkId: string; when: TimelinePictureWhen; expect: { when: TimelinePictureWhen } };

export type TimelineApplyParams = { ops: TimelineOp[]; label?: string };

/** The longest `label` a batch carries, in characters. */
export const TIMELINE_LABEL_MAX = 200;

const OP_NAMES = ['meta', 'move', 'shift', 'picture-when'] as const;
const PATCH_FIELD_OF_EXPECT: Readonly<Record<(typeof TIMELINE_META_PATCH_KEYS)[number], (typeof TIMELINE_META_EXPECT_KEYS)[number]>> = {
  dayOffset: 'dayOffset',
  durationDays: 'durationDays',
  timelineMode: 'timelineMode',
  pov: 'pov',
  storyPart: 'storyPart',
  mainStory: 'mainStory',
  after_add: 'after',
  after_remove: 'after',
};

/**
 * What a `shift` op's `expect.fingerprint` is made of: the scenes' `(nodeId, dayOffset)` pairs in canonical order (by node id, code unit
 * order), hashed to a short string. The tray computes it at proposal time with this same function, so the check cannot disagree with it. A hash and
 * not the list, so a 5,000-scene shift carries a few bytes and not its own before-image.
 */
export function shiftFingerprint(pairs: readonly { readonly nodeId: string; readonly dayOffset: number }[]): string {
  const sorted = [...pairs].sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
  // cyrb53: two 32-bit lanes folded to 53 bits. Not a security hash; a stale check needs only to change when a pair does.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const feed = (text: string): void => {
    for (let at = 0; at < text.length; at += 1) {
      const code = text.charCodeAt(at);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
  };
  for (const pair of sorted) {
    feed(pair.nodeId);
    feed(`\u0000${pair.dayOffset}\n`);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const folded = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `tl1-${sorted.length}-${folded.toString(16)}`;
}

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

export function opError(code: CommandError['code'], index: number, message: string, correctiveHint?: string, field?: string, details?: Record<string, unknown>): Result<never, CommandError> {
  return err({
    code,
    message: `ops[${index}]: ${message}`,
    target: field === undefined ? `ops[${index}]` : `ops[${index}].${field}`,
    ...(correctiveHint === undefined ? {} : { correctiveHint }),
    details: { opIndex: index, ...(details ?? {}) },
  });
}

export const badOp = (index: number, message: string, hint?: string, field?: string): Result<never, CommandError> =>
  opError('invalid-params', index, message, hint, field);

/* ------------------------------------------------------------------ *
 * The shape check
 * ------------------------------------------------------------------ */

function closedKeys(record: Record<string, unknown>, allowed: readonly string[], index: number, where: string): Result<true, CommandError> {
  const extra = Object.keys(record).filter((key) => !allowed.includes(key));
  if (extra.length === 0) return ok(true);
  return badOp(index, `${where} takes no ${extra.map((key) => `"${key}"`).join(', ')}`, `${where} accepts only: ${allowed.join(', ')}`, where === 'the op' ? extra[0] : `${where}.${extra[0]}`);
}

function textField(record: Record<string, unknown>, key: string, index: number, maxChars = 64): Result<string, CommandError> {
  const value = requireNonBlankString(record, key, { maxChars });
  if (value.ok) return value;
  return badOp(index, value.error.message.replace(/^params\./u, ''), value.error.correctiveHint, key);
}

function wholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function idList(value: unknown, index: number, field: string): Result<string[], CommandError> {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || id.trim() === '')) {
    return badOp(index, `${field} must be a list of ids, each a non-blank string, got ${showValue(value)}`, undefined, field);
  }
  return ok([...(value as string[])]);
}

type FieldAccept = (value: unknown) => boolean;

/** One group of fields a patch or an expect shares a value shape with, and the refusal it gives for a wrong one. */
interface FieldGroup {
  readonly keys: readonly string[];
  readonly accepts: FieldAccept;
  readonly refusal: (key: string, value: unknown) => string;
}

const isNumberOrNull: FieldAccept = (value) => value === null || typeof value === 'number';
const isStringOrNull: FieldAccept = (value) => value === null || typeof value === 'string';
const isTrueOrNull: FieldAccept = (value) => value === null || value === true;

const PATCH_FIELD_GROUPS: readonly FieldGroup[] = [
  { keys: ['dayOffset', 'durationDays'], accepts: isNumberOrNull, refusal: (key, value) => `patch.${key} must be a number, or null to clear it, got ${showValue(value)}` },
  { keys: ['pov', 'storyPart'], accepts: isStringOrNull, refusal: (key, value) => `patch.${key} must be a string, or null to clear it, got ${showValue(value)}` },
  { keys: ['mainStory'], accepts: isTrueOrNull, refusal: (_key, value) => `patch.mainStory must be true, or null to clear it, got ${showValue(value)}` },
  { keys: ['timelineMode'], accepts: (value) => typeof value === 'string', refusal: (_key, value) => `patch.timelineMode must be a timeline mode, got ${showValue(value)}` },
];

const EXPECT_FIELD_GROUPS: readonly FieldGroup[] = [
  { keys: ['dayOffset', 'durationDays'], accepts: isNumberOrNull, refusal: (key, value) => `expect.${key} must be the number the plan read, or null when it was not set, got ${showValue(value)}` },
  { keys: ['pov', 'storyPart', 'timelineMode'], accepts: isStringOrNull, refusal: (key, value) => `expect.${key} must be the value the plan read, or null when it was not set, got ${showValue(value)}` },
  { keys: ['mainStory'], accepts: isTrueOrNull, refusal: (_key, value) => `expect.mainStory must be true when the mark was set, or null when it was not, got ${showValue(value)}` },
];

/** Copies the groups' keys from 'raw' into 'into', refusing the first value a group does not accept. */
function copyFieldGroups(raw: Record<string, unknown>, groups: readonly FieldGroup[], index: number, field: string, into: Record<string, unknown>): Result<true, CommandError> {
  for (const group of groups) {
    for (const key of group.keys) {
      const value = raw[key];
      if (value === undefined) continue;
      if (!group.accepts(value)) return badOp(index, group.refusal(key, value), undefined, `${field}.${key}`);
      into[key] = value;
    }
  }
  return ok(true);
}

function parsePatch(raw: unknown, index: number): Result<TimelineMetaPatch, CommandError> {
  if (!isRecord(raw)) return badOp(index, `patch must be an object of scene fields, got ${showValue(raw)}`, 'pass patch as an object with the fields to change', 'patch');
  const closed = closedKeys(raw, TIMELINE_META_PATCH_KEYS, index, 'patch');
  if (!closed.ok) return closed;
  const patch: Record<string, unknown> = {};
  const fields = copyFieldGroups(raw, PATCH_FIELD_GROUPS, index, 'patch', patch);
  if (!fields.ok) return fields;
  for (const key of ['after_add', 'after_remove'] as const) {
    if (raw[key] === undefined) continue;
    const list = idList(raw[key], index, `patch.${key}`);
    if (!list.ok) return list;
    patch[key] = list.value;
  }
  if (Object.keys(patch).length === 0) return badOp(index, 'patch names no field to change', `a meta op patches at least one of ${TIMELINE_META_PATCH_KEYS.join(', ')}`, 'patch');
  return ok(patch as TimelineMetaPatch);
}

function parseMetaExpect(raw: unknown, patch: TimelineMetaPatch, index: number): Result<TimelineMetaExpect, CommandError> {
  if (!isRecord(raw)) return badOp(index, `expect must be an object of the values the plan read, got ${showValue(raw)}`, 'pass expect with every field the patch changes', 'expect');
  const closed = closedKeys(raw, TIMELINE_META_EXPECT_KEYS, index, 'expect');
  if (!closed.ok) return closed;
  const expect: Record<string, unknown> = {};
  const fields = copyFieldGroups(raw, EXPECT_FIELD_GROUPS, index, 'expect', expect);
  if (!fields.ok) return fields;
  if (raw['after'] !== undefined) {
    if (raw['after'] !== null) {
      const list = idList(raw['after'], index, 'expect.after');
      if (!list.ok) return list;
      expect['after'] = list.value;
    } else expect['after'] = null;
  }
  for (const key of Object.keys(patch) as (keyof TimelineMetaPatch)[]) {
    const needed = PATCH_FIELD_OF_EXPECT[key];
    if (expect[needed] === undefined) {
      return badOp(
        index,
        `expect.${needed} is missing, and the patch changes ${key}`,
        needed === 'after'
          ? 'carry the complete array the scene had before (null when it had none), so a stale list cannot be approved'
          : `carry the value the plan read for ${needed} (null when it was not set), so a stale row cannot be approved`,
        `expect.${needed}`,
      );
    }
  }
  return ok(expect as TimelineMetaExpect);
}

function parseWhen(raw: unknown, index: number, field: string): Result<TimelinePictureWhen, CommandError> {
  if (raw === null) return ok(null);
  if (!isRecord(raw)) return badOp(index, `${field} must be {dayOffset?, label?} or null, got ${showValue(raw)}`, undefined, field);
  const closed = closedKeys(raw, ['dayOffset', 'label'], index, field);
  if (!closed.ok) return closed;
  const when: { dayOffset?: number; label?: string } = {};
  if (raw['dayOffset'] !== undefined) {
    if (!isDayOffset(raw['dayOffset'])) return badOp(index, `${field}.dayOffset must be a whole number of days between −${DAY_OFFSET_LIMIT.toLocaleString('en-US')} and ${DAY_OFFSET_LIMIT.toLocaleString('en-US')}`, undefined, `${field}.dayOffset`);
    when.dayOffset = raw['dayOffset'];
  }
  if (raw['label'] !== undefined) {
    if (typeof raw['label'] !== 'string' || [...raw['label']].length > 200) return badOp(index, `${field}.label must be text of at most 200 characters`, undefined, `${field}.label`);
    when.label = raw['label'];
  }
  return ok(when);
}

type OpParser = (entry: Record<string, unknown>, index: number) => Result<TimelineOp, CommandError>;

function parseMetaOp(entry: Record<string, unknown>, index: number): Result<TimelineOp, CommandError> {
  const closed = closedKeys(entry, ['op', 'nodeId', 'patch', 'expect'], index, 'the op');
  if (!closed.ok) return closed;
  const nodeId = textField(entry, 'nodeId', index);
  if (!nodeId.ok) return nodeId;
  const patch = parsePatch(entry['patch'], index);
  if (!patch.ok) return patch;
  const expect = parseMetaExpect(entry['expect'], patch.value, index);
  if (!expect.ok) return expect;
  return ok({ op: 'meta', nodeId: nodeId.value, patch: patch.value, expect: expect.value });
}

function parseMoveOp(entry: Record<string, unknown>, index: number): Result<TimelineOp, CommandError> {
  const closed = closedKeys(entry, ['op', 'nodeId', 'newParentId', 'index', 'expect'], index, 'the op');
  if (!closed.ok) return closed;
  const nodeId = textField(entry, 'nodeId', index);
  if (!nodeId.ok) return nodeId;
  const newParentId = textField(entry, 'newParentId', index);
  if (!newParentId.ok) return newParentId;
  const at = entry['index'];
  if (!wholeNumber(at) || at < 0) return badOp(index, `index must be a whole number, zero or more, got ${showValue(at)}`, 'index counts the new parent’s children without the moved node', 'index');
  const expect = entry['expect'];
  if (!isRecord(expect)) return badOp(index, `expect must be {parentId, index}, got ${showValue(expect)}`, 'carry where the node was when the move was proposed', 'expect');
  const expectClosed = closedKeys(expect, ['parentId', 'index'], index, 'expect');
  if (!expectClosed.ok) return expectClosed;
  const parentId = textField(expect, 'parentId', index);
  if (!parentId.ok) return parentId;
  if (!wholeNumber(expect['index']) || expect['index'] < 0) return badOp(index, `expect.index must be a whole number, zero or more, got ${showValue(expect['index'])}`, undefined, 'expect.index');
  return ok({ op: 'move', nodeId: nodeId.value, newParentId: newParentId.value, index: at, expect: { parentId: parentId.value, index: expect['index'] } });
}

function parseShiftOp(entry: Record<string, unknown>, index: number): Result<TimelineOp, CommandError> {
  const closed = closedKeys(entry, ['op', 'delta', 'nodeIds', 'expect'], index, 'the op');
  if (!closed.ok) return closed;
  const delta = entry['delta'];
  if (!wholeNumber(delta) || delta === 0) return badOp(index, `delta must be a whole number of days other than zero, got ${showValue(delta)}`, 'a shift of zero days changes nothing', 'delta');
  if (Math.abs(delta) > 2 * DAY_OFFSET_LIMIT) return badOp(index, `delta ${delta} is further than any day offset can move`, undefined, 'delta');
  const raw = entry['nodeIds'];
  if (Array.isArray(raw) && raw.length > TIMELINE_SHIFT_NODES_MAX) {
    return opError('limit-exceeded', index, `nodeIds has ${raw.length} entries, limit ${TIMELINE_SHIFT_NODES_MAX}`, `shift at most ${TIMELINE_SHIFT_NODES_MAX} scenes in one op`, 'nodeIds');
  }
  const nodeIds = idList(raw, index, 'nodeIds');
  if (!nodeIds.ok) return nodeIds;
  if (nodeIds.value.length === 0) return badOp(index, 'nodeIds names no scene to shift', 'name the dated scenes the shift moves', 'nodeIds');
  if (new Set(nodeIds.value).size !== nodeIds.value.length) return badOp(index, 'nodeIds names a scene more than once', 'give each scene once', 'nodeIds');
  const expect = entry['expect'];
  if (!isRecord(expect)) return badOp(index, `expect must be {fingerprint}, got ${showValue(expect)}`, 'carry the fingerprint of the scenes’ days, from shiftFingerprint', 'expect');
  const expectClosed = closedKeys(expect, ['fingerprint'], index, 'expect');
  if (!expectClosed.ok) return expectClosed;
  const fingerprint = textField(expect, 'fingerprint', index);
  if (!fingerprint.ok) return fingerprint;
  return ok({ op: 'shift', delta, nodeIds: nodeIds.value, expect: { fingerprint: fingerprint.value } });
}

function parsePictureWhenOp(entry: Record<string, unknown>, index: number): Result<TimelineOp, CommandError> {
  const closed = closedKeys(entry, ['op', 'linkId', 'when', 'expect'], index, 'the op');
  if (!closed.ok) return closed;
  const linkId = textField(entry, 'linkId', index);
  if (!linkId.ok) return linkId;
  const when = parseWhen(entry['when'], index, 'when');
  if (!when.ok) return when;
  const expect = entry['expect'];
  if (!isRecord(expect)) return badOp(index, `expect must be {when}, got ${showValue(expect)}`, undefined, 'expect');
  const expectClosed = closedKeys(expect, ['when'], index, 'expect');
  if (!expectClosed.ok) return expectClosed;
  if (!('when' in expect)) return badOp(index, 'expect.when is missing', 'carry the pin the plan read, or null when the link had none', 'expect.when');
  const expectedWhen = parseWhen(expect['when'], index, 'expect.when');
  if (!expectedWhen.ok) return expectedWhen;
  return ok({ op: 'picture-when', linkId: linkId.value, when: when.value, expect: { when: expectedWhen.value } });
}

/** The parser for each op name: the routing table 'parseOp' reads after it has checked the name is one of them. */
const OP_PARSERS: Readonly<Record<(typeof OP_NAMES)[number], OpParser>> = {
  meta: parseMetaOp,
  move: parseMoveOp,
  shift: parseShiftOp,
  'picture-when': parsePictureWhenOp,
};

function parseOp(entry: unknown, index: number): Result<TimelineOp, CommandError> {
  if (!isRecord(entry)) return badOp(index, `an op must be an object, got ${showValue(entry)}`, `each op is one of ${OP_NAMES.join(', ')}`);
  const name = entry['op'];
  if (typeof name !== 'string' || !(OP_NAMES as readonly string[]).includes(name)) {
    return badOp(index, `op must be one of ${OP_NAMES.join(', ')}, got ${showValue(name)}`, undefined, 'op');
  }
  return OP_PARSERS[name as (typeof OP_NAMES)[number]](entry, index);
}

/** The ops of a batch, shape-checked: closed keys, 1 to {@link TIMELINE_OPS_MAX} ops, every `expect` entry a patch needs. State is not read. */
export function parseTimelineOps(raw: unknown): Result<TimelineOp[], CommandError> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return err({
      code: 'invalid-params',
      message: `params.ops must be a non-empty array of timeline ops, got ${showValue(raw)}`,
      correctiveHint: 'pass one op for each change the batch makes',
      target: 'ops',
    });
  }
  if (raw.length > TIMELINE_OPS_MAX) {
    return err({
      code: 'limit-exceeded',
      message: `params.ops has ${raw.length} entries, limit ${TIMELINE_OPS_MAX}`,
      correctiveHint: `send at most ${TIMELINE_OPS_MAX} ops; a shift moves any number of scenes as one op`,
      target: 'ops',
    });
  }
  const ops: TimelineOp[] = [];
  for (const [index, entry] of raw.entries()) {
    const parsed = parseOp(entry, index);
    if (!parsed.ok) return parsed;
    ops.push(parsed.value);
  }
  return ok(ops);
}

