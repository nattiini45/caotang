/**
 * A picture of the writer's own as Modern's wallpaper (modern-interface.md §5.3), loaded only when a picture is chosen or shown.
 *
 * A chosen file is decoded, scaled so its longer edge is at most {@link MAX_EDGE} pixels, and saved again as a JPEG, which drops
 * its metadata (a photo's location among it). The JPEG's bytes are kept in this browser's app database under {@link PICTURE_DB_KEY}, never
 * in a project, a bundle or an export. Its colours are measured on a small copy, as the backdrop blur sees them, and
 * wallpaper-glass.ts works out the glass it needs; wallpaper.ts keeps that measurement with the choice, so the glass is right from
 * the first paint, before the picture itself has loaded.
 */

import { activeAppDb, openAppDb, type AppDb } from './app-db.js';
import { currentWallpaper, setWallpaper, wallpaperRevision } from './wallpaper.js';
import { pictureGlass, type PictureGlass, type Rgb } from './wallpaper-glass.js';

export const PICTURE_DB_KEY = 'modern.wallpaper.picture';
export const MAX_EDGE = 2560;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'] as const;
const SAMPLE = { width: 32, height: 20 } as const;
const QUALITY = 0.86;

export type PictureResult =
  | { readonly kind: 'shown'; readonly glass: PictureGlass }
  | { readonly kind: 'kept'; readonly glass: PictureGlass }
  | { readonly kind: 'superseded' }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'not-a-picture' }
  | { readonly kind: 'not-kept' };

/** The size a picture is scaled to: its longer edge at most `max`, never enlarged. */
export function scaledSize(width: number, height: number, max: number = MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Every pixel of an RGBA sample as a colour. */
export function coloursOf(data: ArrayLike<number>): Rgb[] {
  const colours: Rgb[] = [];
  for (let at = 0; at + 3 < data.length; at += 4) colours.push([data[at]!, data[at + 1]!, data[at + 2]!]);
  return colours;
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return element;
}

function encode(source: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => source.toBlob(resolve, 'image/jpeg', QUALITY));
}

// The bytes, not the Blob: WebKit's IndexedDB refuses to store a Blob in some contexts.
interface KeptBytes {
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

let shownUrl: string | null = null;
// Each import takes the next number; one that a later import overtook writes nothing, so the last picture chosen is the one kept.
let imports = 0;

function show(blob: Blob | null): void {
  if (shownUrl !== null) URL.revokeObjectURL(shownUrl);
  shownUrl = blob === null ? null : URL.createObjectURL(blob);
  const root = document.documentElement;
  if (shownUrl === null) root.style.removeProperty('--wp-picture');
  else root.style.setProperty('--wp-picture', `url("${shownUrl}")`);
}

/** Reads, scales, measures and keeps a picture, and shows it. */
export async function choosePicture(file: File, db: AppDb | null = activeAppDb()): Promise<PictureResult> {
  const started = wallpaperRevision();
  const mine = ++imports;
  if (file.size > MAX_FILE_BYTES) return { kind: 'too-large' };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { kind: 'not-a-picture' };
  }
  const size = scaledSize(bitmap.width, bitmap.height);
  const full = canvas(size.width, size.height);
  const sample = canvas(SAMPLE.width, SAMPLE.height);
  const fullContext = full.getContext('2d');
  const sampleContext = sample.getContext('2d', { willReadFrequently: true });
  if (fullContext === null || sampleContext === null) {
    bitmap.close();
    return { kind: 'not-a-picture' };
  }
  fullContext.fillStyle = '#000';
  fullContext.fillRect(0, 0, size.width, size.height);
  fullContext.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  sampleContext.imageSmoothingQuality = 'high';
  sampleContext.drawImage(full, 0, 0, SAMPLE.width, SAMPLE.height);
  const glass = pictureGlass(coloursOf(sampleContext.getImageData(0, 0, SAMPLE.width, SAMPLE.height).data));
  const blob = await encode(full);
  if (blob === null) return { kind: 'not-a-picture' };
  const bytes = await blob.arrayBuffer();
  if (mine !== imports) return { kind: 'superseded' };
  try {
    if (db === null) throw new Error('No app database.');
    await db.put(PICTURE_DB_KEY, { type: blob.type, bytes } satisfies KeptBytes);
  } catch {
    return { kind: 'not-kept' };
  }
  if (mine !== imports) return { kind: 'superseded' };
  // A wallpaper chosen while this picture was being read wins: the picture is kept as My picture, not shown over that choice.
  const shown = wallpaperRevision() === started;
  setWallpaper({ builtIn: currentWallpaper().builtIn, picture: { shown, glass } });
  show(shown ? blob : null);
  return { kind: shown ? 'shown' : 'kept', glass };
}

/** Shows the kept picture when the choice says so; a picture the database lost returns the stage to the chosen built-in. */
export async function loadPicture(db: AppDb | null = activeAppDb()): Promise<void> {
  const choice = currentWallpaper();
  if (choice.picture?.shown !== true || shownUrl !== null) return;
  let kept: Partial<KeptBytes> | undefined;
  try {
    kept = await (db ?? (await openAppDb(indexedDB))).get<KeptBytes>(PICTURE_DB_KEY);
  } catch {
    return;
  }
  if (currentWallpaper().picture?.shown !== true || shownUrl !== null) return;
  if (kept?.bytes instanceof ArrayBuffer) show(new Blob([kept.bytes], { type: kept.type ?? 'image/jpeg' }));
  else setWallpaper({ builtIn: choice.builtIn, picture: null });
}

/** Removes the kept picture; the stage returns to the chosen built-in. */
export async function removePicture(db: AppDb | null = activeAppDb()): Promise<void> {
  setWallpaper({ builtIn: currentWallpaper().builtIn, picture: null });
  show(null);
  await db?.delete(PICTURE_DB_KEY).catch(() => undefined);
}
