/**
 * Helpers the six vendor templates share. They keep each template's map short, and they
 * leave the vendor-specific parts in the template file, where a reader looks for them.
 */

import type { ReferenceType, ResolvedReference, VideoPrompt, VideoShotRef } from '../model.js';
import { clean, joinSentences, promptParts } from '../compose.js';

/**
 * The file names of the image and character references, in resolution order, or undefined when there are none, so
 * the payload leaves the list out. Unnamed ones are left out.
 */
export function imageRefNames(references: readonly ResolvedReference[]): string[] | undefined {
  const names = references.flatMap((reference) =>
    (reference.type === 'image' || reference.type === 'character') && reference.fileName !== undefined ? [reference.fileName] : [],
  );
  return names.length > 0 ? names : undefined;
}

/** The shot's negative prompt, cleaned, or undefined when it has none. */
export function negativeOf(shot: VideoShotRef): string | undefined {
  const negative = clean(shot.negativePrompt);
  return negative === '' ? undefined : negative;
}

/** The file name of the first resolved reference of one type, when there is one. */
export function refName(references: readonly ResolvedReference[], type: ReferenceType): string | undefined {
  return references.find((reference) => reference.type === type && reference.fileName !== undefined)?.fileName;
}

/**
 * The camera-first visual sentence most vendors take: camera, subject and action, context,
 * style, each as a sentence. The shared default, which a template overrides only when its
 * vendor documents a different order.
 */
export function visualSentences(prompt: VideoPrompt): string {
  const parts = promptParts(prompt);
  return joinSentences([parts.camera, [parts.subject, parts.action].filter((part) => part !== '').join(' '), parts.context, parts.style]);
}
