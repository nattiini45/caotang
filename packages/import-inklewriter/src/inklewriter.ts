/**
 * The Inklewriter JSON reader (issue #286). Inklewriter stories export as JSON; inkle's MIT converter (vendored as
 * inklewriter-convert.ts) turns one into Ink, and the shared whole-story planner (`planInkImport`, `@caotang/dialogue`)
 * turns that Ink into containers. This wrapper is the typed, checked surface over the vendored converter: it parses the
 * JSON, refuses anything that is not a story or whose first stitch is missing, gives a usable name to every section label
 * and flag name the converter would leave empty (reporting each rename), never lets the converter's throws escape, lists
 * the stitch images by URL (the import never fetches them; it offers no download control) and names the editor data it
 * cannot bring in. DOM-free, no eval and no network, so it runs on the main thread, in the import Worker and in Node; the
 * preview source and command wire it to the dialog later.
 *
 * The reader is the sequence: decode and check the JSON, refuse a story whose stitch map cannot be converted (the
 * `stitchMapProblem` step), repair unusable names through `renames.ts`, run the converter into the planner, collect
 * the images and name the losses.
 */

import { planInkImport } from '@caotang/dialogue';
import { convert } from './inklewriter-convert.js';
import { nameUnusableLabels, type InklewriterJSON } from './renames.js';
import type { InklewriterImage, InklewriterResult } from './types.js';

export type { InklewriterImage, InklewriterImport, InklewriterRename, InklewriterResult } from './types.js';

const decoder = new TextDecoder();

const refusal = (error: { readonly code: string; readonly message: string }): InklewriterResult => ({ ok: false, error });

/** The fields the converter reads before it can do anything; a JSON missing them is not an Inklewriter story. */
function isInklewriter(value: unknown): value is InklewriterJSON {
  if (value === null || typeof value !== 'object') return false;
  const data = (value as { data?: unknown }).data;
  if (data === null || typeof data !== 'object') return false;
  const stitches = (data as { stitches?: unknown }).stitches;
  return (
    typeof (value as { title?: unknown }).title === 'string' &&
    typeof (data as { initial?: unknown }).initial === 'string' &&
    stitches !== null &&
    typeof stitches === 'object'
  );
}

/** The images each stitch carries, in story order, by URL. */
function collectImages(json: InklewriterJSON): InklewriterImage[] {
  const images: InklewriterImage[] = [];
  for (const name of Object.keys(json.data.stitches)) {
    const stitch = json.data.stitches[name];
    if (stitch === undefined || !Array.isArray(stitch.content)) continue;
    for (const item of stitch.content) {
      if (item !== null && typeof item === 'object' && typeof (item as { image?: unknown }).image === 'string') {
        images.push({ url: (item as { image: string }).image, stitch: name });
      }
    }
  }
  return images;
}

/**
 * Why the stitch map cannot be converted, or null when it can. The converter diverts to `data.initial` by name, so a map
 * that is empty, or that does not hold that stitch, makes it write `-> undefined` — text the planner would then store as a
 * container. Refused here instead, where the writer is told what is wrong with the file.
 */
function stitchMapProblem(json: InklewriterJSON): { readonly code: string; readonly message: string } | null {
  const names = Object.keys(json.data.stitches);
  if (names.length === 0) {
    return { code: 'no-stitches', message: 'the story holds no stitches, so there is nothing to import' };
  }
  const first = json.data.stitches[json.data.initial];
  if (first === undefined || !Array.isArray(first.content)) {
    return {
      code: 'initial-missing',
      message: 'the stitch the story starts at is not in the file, so the import cannot tell where it begins',
    };
  }
  return null;
}

/** Reads an Inklewriter JSON export. Never throws for anything about the input: a refusal is `{ ok: false, error }`. */
export function readInklewriter(bytes: Uint8Array, fileName = ''): InklewriterResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return refusal({ code: 'not-json', message: 'the file is not JSON; an Inklewriter export is a .json story' });
  }
  if (!isInklewriter(parsed)) {
    return refusal({ code: 'not-inklewriter', message: 'the JSON is not an Inklewriter story: it has no title, data.initial and stitches' });
  }
  const problem = stitchMapProblem(parsed);
  if (problem !== null) return refusal(problem);

  const renames = nameUnusableLabels(parsed);

  let ink: string;
  try {
    // terminateAllLooseEnds: a stitch that leads nowhere ends the story rather than falling off it.
    ink = convert(parsed, true);
  } catch (error) {
    return refusal({ code: 'convert-failed', message: error instanceof Error ? error.message : String(error) });
  }

  const plan = planInkImport(ink);
  const images = collectImages(parsed);
  const title = parsed.title !== '' ? parsed.title : fileName.replace(/\.json$/i, '') || 'Untitled';

  // Inklewriter keeps the editor's layout (where each stitch sat on the page); Caotang has no place for it.
  const losses = ['Inklewriter editor data (stitch positions) not imported'];
  const notices: string[] = [];

  return { ok: true, value: { plan, ink, title, images, losses, notices, renames } };
}
