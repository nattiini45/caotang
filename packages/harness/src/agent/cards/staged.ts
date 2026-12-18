/**
 * The card's view of a staged proposal: whether the provider cut it, the prompt preview behind it (validated, because a
 * stored proposal is untrusted), and the step's cost when it carries one.
 */

import type { PromptPreview } from '@caotang/context';
import { isRecord } from '../../util.js';
import { contextOverridesOk } from '../context.js';
import type { StepCost } from './cost.js';

/** What a staged proposal shows a card: whether the provider cut it, the prompt behind it, and the step's cost when it has one. */
export interface StagedView {
  readonly cut: boolean;
  readonly context?: PromptPreview;
  readonly cost?: StepCost;
}

/** A staged proposal's cost, as the card reads it: three numbers, or nothing. A proposal that carries no cost has none. */
function costOf(value: unknown): StepCost | undefined {
  if (!isRecord(value)) return undefined;
  const { promptUsd, completionUsd, totalUsd } = value;
  if (typeof promptUsd !== 'number' || typeof completionUsd !== 'number' || typeof totalUsd !== 'number') return undefined;
  return { promptUsd, completionUsd, totalUsd, ...(value['includesThinking'] === true ? { includesThinking: true as const } : {}) };
}

/** The card's view of one staged proposal. A step with nothing staged shows neither a cut nor a prompt. */
export function stagedOf(proposal: unknown): StagedView {
  if (!isRecord(proposal)) return { cut: false };
  const context = previewOf(proposal['context']);
  const cost = costOf(proposal['cost']);
  return {
    cut: proposal['cut'] === true,
    ...(context === undefined ? {} : { context }),
    ...(cost === undefined ? {} : { cost }),
  };
}

const count = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item) && item >= 0;
const optionalCounts = (item: Record<string, unknown>, keys: readonly string[]) => keys.every((key) => item[key] === undefined || count(item[key]));
const LAYER_IDS = ['L0', 'LI', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'];
const layerId = (id: unknown): boolean => typeof id === 'string' && LAYER_IDS.includes(id);
const reference = (item: Record<string, unknown>) => item['ref'] === undefined || contextOverridesOk({ include: [item['ref']] });

/** The reason kinds a context layer can report, each as the check of the fields the preview must carry with it. */
const REASON_CHECKS: Readonly<Record<string, (item: Record<string, unknown>) => boolean>> = {
  'writer-excluded': () => true, never: () => true, 'empty-description': () => true, 'manual-unattached': () => true, withheld: () => true, 'forward-outline': () => true,
  'pin-limit': (item) => count(item['limit']),
  'scope-limit': (item) => count(item['limit']),
  budget: (item) => layerId(item['layer']) && count(item['budget']) && count(item['rank']),
  'total-budget': (item) => layerId(item['layer']) && count(item['total']) && count(item['rank']),
  'instructions-cap': (item) => typeof item['file'] === 'string' && count(item['sentTokens']) && count(item['totalTokens']),
  'reserve-overflow': (item) => layerId(item['layer']) && count(item['need']) && count(item['budget']) && (item['pinned'] === undefined || item['pinned'] === true),
};
const reason = (item: unknown): boolean => {
  if (!isRecord(item)) return false;
  const kind = item['kind'];
  return typeof kind === 'string' && Object.hasOwn(REASON_CHECKS, kind) && REASON_CHECKS[kind]?.(item) === true;
};

function previewOf(value: unknown): PromptPreview | undefined {
  if (!isRecord(value)) return undefined;
  const named = (items: unknown) => Array.isArray(items) && items.every((item: unknown) => isRecord(item) && typeof item['name'] === 'string' && typeof item['reason'] === 'string');
  if (!count(value['promptTokens']) || !count(value['completionTokens'])) return undefined;
  const payload = value['payload'];
  if (!Array.isArray(payload) || !payload.every((message: unknown) => isRecord(message) && typeof message['role'] === 'string' && ['system', 'user', 'assistant', 'tool'].includes(message['role']) &&
    (typeof message['content'] === 'string' || (Array.isArray(message['content']) && message['content'].every((part: unknown) => isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string'))) &&
    (message['parts'] === undefined || (Array.isArray(message['parts']) && message['parts'].every((part: unknown) => isRecord(part) && typeof part['text'] === 'string' && (part['cacheBoundary'] === undefined || typeof part['cacheBoundary'] === 'boolean')))))) return undefined;
  const images = value['images'];
  if (!Array.isArray(images) || !images.every((image: unknown) => isRecord(image) && typeof image['hash'] === 'string' && count(image['size']) &&
    typeof image['mime'] === 'string' && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image['mime']) && (image['caption'] === undefined || typeof image['caption'] === 'string'))) return undefined;
  const layers = value['layers'];
  if (!Array.isArray(layers) || !layers.every((layer: unknown) => isRecord(layer) && layerId(layer['id']) && typeof layer['name'] === 'string' && typeof layer['included'] === 'boolean' && count(layer['tokens']) &&
    optionalCounts(layer, ['budget', 'fraction']) && (layer['likelyCached'] === undefined || layer['likelyCached'] === true) &&
    Array.isArray(layer['notes']) && layer['notes'].every((note: unknown) => typeof note === 'string') &&
    Array.isArray(layer['drops']) && layer['drops'].every((drop: unknown) => isRecord(drop) && typeof drop['label'] === 'string' && typeof drop['text'] === 'string' && reference(drop) && reason(drop['reason'])) &&
    (layer['kept'] === undefined || (Array.isArray(layer['kept']) && layer['kept'].every((item: unknown) => isRecord(item) && typeof item['label'] === 'string' && typeof item['reason'] === 'string' && count(item['tokens']) && reference(item)))))) return undefined;
  const codex = value['codex'];
  const story = value['storySoFar'];
  if (!isRecord(codex) || !named(codex['included']) || !named(codex['dropped']) || !isRecord(story) || !count(story['omittedOlder']) || !Array.isArray(story['included']) || !story['included'].every((item: unknown) => typeof item === 'string')) return undefined;
  const focus = value['focus'];
  if (focus !== undefined && (!isRecord(focus) || typeof focus['head'] !== 'string' || typeof focus['summary'] !== 'string')) return undefined;
  const window = value['window'];
  if (window !== undefined && (!isRecord(window) || !count(window['contextWindow']) || (window['warning'] !== undefined && typeof window['warning'] !== 'string'))) return undefined;
  const cache = value['cache'];
  if (cache !== undefined && (!isRecord(cache) || typeof cache['key'] !== 'string' || !count(cache['prefixTokens']) || !count(cache['readMultiplier']))) return undefined;
  const cost = value['cost'];
  if (cost !== undefined && (!isRecord(cost) || !count(cost['promptUsd']) || !count(cost['completionUsd']) || !count(cost['totalUsd']) || !optionalCounts(cost, ['cachedTokens']) || (cost['includesThinking'] !== undefined && cost['includesThinking'] !== true))) return undefined;
  return value as unknown as PromptPreview;
}
