/**
 * The production formats: the shot list, the contact sheet and the prompt pack (storyboard.md §6, video-prompt-pack.md §5).
 */

import { PDF_MIME } from '@caotang/screenplay';
import type { ProjectState } from '@caotang/store';
import { exportNumbers, planContactSheet, isPlainObject, isShotNode, readShotMeta, SHOT_LIST_COLUMNS, renderShotListCsv, shotFieldOf, shotListRows, shotsInBinderOrder, type DialogueCoverage, type SheetImageStatus } from '@caotang/storyboard';
import { VIDEO_TEMPLATE_IDS, fileNameFor, preparePack, renderPromptPack, templateById, type AssetRecord, type CoveredScript, type ShotNode, type StoryboardSnapshot, type VideoShotRef } from '@caotang/video-prompt-pack';

import { colourEmojiDefault } from '../colour-emoji-option.js';
import { MediaRefusedError } from '../errors.js';
import { drawContactSheet } from '../render-contact-sheet.js';
import { prepareSheet, type XlsxCell } from '../render-xlsx.js';
import { type MediaRequest, type MediaOutput, JSON_MIME, CSV_MIME, selectedNodes, titleOf, xlsxFile } from './shared.js';

/**
 * The shot list as CSV, one row per shot in binder order. The renderer owns the columns, the numbering and
 * the formula guard; this recipe owns the selection, the refusal for an empty list, and the asset names the
 * image column reads.
 */
export function shotListOutput(request: MediaRequest): MediaOutput {
  const fileNames = new Map([...request.assets].map(([id, asset]) => [id, asset.fileName] as const));
  const listed = renderShotListCsv(request.state, request.includeRootIds, fileNames);
  if (listed.rowCount === 0) {
    throw new MediaRefusedError('shot-list-csv', ['the selection holds no shot, so there is no shot list to write']);
  }
  return {
    files: [{ name: `${request.base} (shot list).csv`, mimeType: CSV_MIME, text: listed.csv }],
    blockCount: listed.rowCount,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...listed.notes, ...bareShotNotes(request)],
  };
}

/**
 * The shot list as a spreadsheet: the CSV's columns and rows, in one sheet (storyboard.md §6, the XLSX variant at the
 * spreadsheet gate, §8 A4). The shot number and the duration are number cells; the text is written as typed.
 */
export function shotListXlsxOutput(request: MediaRequest): MediaOutput {
  const fileNames = new Map([...request.assets].map(([id, asset]) => [id, asset.fileName] as const));
  const listed = shotListRows(request.state, request.includeRootIds, fileNames);
  if (listed.rows.length === 0) {
    throw new MediaRefusedError('shot-list-xlsx', ['the selection holds no shot, so there is no shot list to write']);
  }
  const rows: XlsxCell[][] = listed.rows.map((row) => SHOT_LIST_COLUMNS.map((column) => row[column]));
  const prepared = prepareSheet({ name: 'Shot list', title: `${request.title} (shot list)`, columns: [...SHOT_LIST_COLUMNS], rows });
  return {
    files: [xlsxFile(`${request.base} (shot list).xlsx`, prepared.sheet)],
    blockCount: listed.rows.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...listed.notes, ...prepared.notes, ...bareShotNotes(request)],
  };
}

/**
 * A shot with no metadata on record lists with every column but its number blank, and the renderer writes it so. The
 * log says so, because a shot the writer filled in and the store did not keep looks the same as one nobody filled in.
 */
function bareShotNotes(request: MediaRequest, consequence = 'its columns are blank'): string[] {
  const shots = shotsInBinderOrder(request.state, request.includeRootIds);
  const numbers = exportNumbers(shots);
  return shots
    .filter((node) => {
      const raw = shotFieldOf(node);
      return raw === undefined || raw === null;
    })
    .map((node) => `shot ${numbers.get(node.id) ?? 0}: no shot metadata is on record, so ${consequence}`);
}

/* ------------------------------------------------------------------ *
 * The production format: the contact sheet (storyboard.md §6)
 * ------------------------------------------------------------------ */

/** The header the contact sheet prints on each page, filled from the template variables (storyboard.md §6). */
export const CONTACT_SHEET_HEADER = '{project} — {storyboard} — {date}';

/**
 * Whether a stored picture can be drawn on the sheet: PNG and JPEG are embedded, and a WebP when the compile can transcode it
 * (the bytes decide that at draw time, not the name); a WebP without a transcoder and a missing picture show the caption.
 */
function sheetImageStatus(assets: ReadonlyMap<string, AssetRecord>, assetId: string, canTranscode: boolean): SheetImageStatus {
  const record = assets.get(assetId);
  if (record === undefined) {
    return { drawn: false, note: `image ${assetId} is not in assets/, so its cards show the caption` };
  }
  if (!canTranscode && /\.webp$/i.test(record.fileName)) {
    return { drawn: false, note: `image ${assetId} is a WebP file, which the PDF cannot embed, so its cards show the caption` };
  }
  return { drawn: true };
}

/**
 * The contact sheet as a PDF: a grid of shot cards in binder order, each with its picture, number chip, spec row and action
 * lines, paginated on A4 or US Letter (storyboard.md §6). The page plan is made here, synchronously, so the gate (a selection
 * with no shot) refuses before anything is reserved; the picture bytes are read and the PDF is drawn when the file renders.
 */
export function contactSheetOutput(request: MediaRequest): MediaOutput {
  const shots = shotsInBinderOrder(request.state, request.includeRootIds);
  if (shots.length === 0) {
    throw new MediaRefusedError('contact-sheet-pdf', ['the selection holds no shot, so there is no contact sheet to draw']);
  }
  const pageSize = request.pageSize ?? 'A4';
  const paper = request.paperFrames === true;
  const planned = planContactSheet(request.state, request.includeRootIds, (assetId) => sheetImageStatus(request.assets, assetId, request.transcodePicture !== undefined), {
    pageSize,
    headerTemplate: CONTACT_SHEET_HEADER,
    project: request.title,
    date: request.date,
    ...(paper ? { paperFrames: true } : {}),
  });
  const readAsset = request.readAsset;
  // The contact sheet is a visual document, so its emoji are in colour unless the recipe says otherwise. A host with no colour file
  // keeps the black-and-white sheet it always wrote, and says so only when the recipe asked for colour.
  const colour = (request.colourEmoji ?? colourEmojiDefault('contact-sheet-pdf')) && (request.loadColourEmoji !== undefined || request.colourEmoji === true);
  const notes = [...planned.notes];
  if (readAsset === undefined && planned.pictures.size > 0) {
    notes.push('contact sheet: this compile cannot read the pictures, so every card shows its caption');
  }
  const pages = planned.plan.pages.length;
  notes.push(`contact sheet: ${pages} ${pages === 1 ? 'page' : 'pages'} of ${planned.plan.cardsPerPage} shots each, ${pageSize}`);
  if (paper) notes.push('contact sheet: paper frames, so each card is an empty frame to draw in and no picture is drawn');
  const at = new Date(request.at ?? Date.now());
  const title = planned.plan.pages[0]?.title.text ?? request.title;
  return {
    files: [
      {
        name: `${request.base} (${paper ? 'paper frames' : 'contact sheet'}).pdf`,
        mimeType: PDF_MIME,
        bytes: () =>
          drawContactSheet({
            plan: planned.plan,
            pictures: readAsset === undefined ? new Map() : planned.pictures,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            title,
            ...(request.author.trim() === '' ? {} : { author: request.author }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadBoldFallbackFont === undefined ? {} : { loadBoldFallbackFont: request.loadBoldFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(colour ? { colourEmoji: true } : {}),
            ...(colour && request.loadColourEmoji !== undefined ? { loadColourEmoji: request.loadColourEmoji } : {}),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
            ...(request.transcodePicture === undefined ? {} : { transcodePicture: request.transcodePicture }),
            ...(request.language === undefined ? {} : { language: request.language }),
            at,
          }),
      },
    ],
    blockCount: shots.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...notes, ...(paper ? [] : bareShotNotes(request, 'its card shows its number and "No image", with no camera details or action'))],
  };
}

/* ------------------------------------------------------------------ *
 * The AI-video format: the prompt pack (video-prompt-pack.md §5)
 * ------------------------------------------------------------------ */

/**
 * The script text a shot covers, each range labelled with its scene's title. The text is the anchor's captured
 * text: the pack does not re-resolve the anchor against the current body (edit-anchors.md §3 owns that).
 */
function coveredOf(state: ProjectState, dialogue: readonly DialogueCoverage[] | undefined): CoveredScript[] {
  return (dialogue ?? []).map((coverage) => ({ label: titleOf(state, coverage.docId), text: coverage.anchor.exact }));
}

/**
 * The stored prompt records of one shot, kept when they have the shape the pack reads. A record that does not
 * is left out and named in the notes, so a hand-edited value cannot reach the vendor mapping as a crash.
 */
function vendorRecordsOf(raw: readonly unknown[] | undefined, shotId: string, notes: string[]): VideoShotRef[] {
  const records: VideoShotRef[] = [];
  for (const item of raw ?? []) {
    if (isPlainObject(item) && typeof item.vendor === 'string' && typeof item.mode === 'string' && isPlainObject(item.prompt)) {
      records.push({ ...item, references: Array.isArray(item.references) ? item.references : [] } as unknown as VideoShotRef);
    } else {
      notes.push(`shot ${shotId}: a prompt record that is not in the prompt pack's shape was left out`);
    }
  }
  return records;
}

/** The storyboard the pack reads, built from the project: the selected shots, the tree, the codex and the assets. */
function storyboardOf(request: MediaRequest, notes: string[]): StoryboardSnapshot {
  const shots = selectedNodes(request.state, request.includeRootIds)
    .filter((node) => isShotNode(node))
    .map((node): ShotNode => {
      const read = readShotMeta(shotFieldOf(node));
      const shotSize = read.meta.shotSize ?? unknownString(read.unknownValues.shotSize);
      const cameraAngle = read.meta.cameraAngle ?? unknownString(read.unknownValues.cameraAngle);
      const cameraMovement = read.meta.cameraMovement ?? unknownString(read.unknownValues.cameraMovement);
      return {
        id: node.id,
        covered: coveredOf(request.state, read.meta.dialogue),
        vendorRefs: vendorRecordsOf(read.meta.vendorRefs, node.id, notes),
        ...(read.meta.action === undefined ? {} : { action: read.meta.action }),
        ...(read.meta.imageAlt === undefined ? {} : { imageAlt: read.meta.imageAlt }),
        ...(shotSize === undefined ? {} : { shotSize }),
        ...(cameraAngle === undefined ? {} : { cameraAngle }),
        ...(cameraMovement === undefined ? {} : { cameraMovement }),
        ...(read.meta.lens === undefined ? {} : { lens: read.meta.lens }),
        ...(read.meta.durationSec === undefined ? {} : { durationSec: read.meta.durationSec }),
      };
    });
  return {
    tree: request.state.manifest.tree,
    shots,
    codex: request.state.manifest.codex ?? [],
    assets: request.assets,
  };
}

function unknownString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The three pack artifacts, the JSON, the Markdown and the CSV, from one run (video-prompt-pack.md §5). The
 * gate is the pack's own, and it is fail-closed: a run with any error row writes nothing, and the rows are named.
 * A warning does not stop it, and it goes into the log.
 */
export function promptPackOutput(request: MediaRequest): MediaOutput {
  const vendor = request.vendor;
  if (vendor === undefined || vendor.trim() === '') {
    throw new MediaRefusedError('promptpack', ['the recipe names no vendor template, and a prompt pack is written for one (its templateId)']);
  }
  const template = templateById(vendor);
  if (template === undefined) {
    throw new MediaRefusedError('promptpack', [
      `"${vendor}" is not an installed vendor template. The installed templates are ${VIDEO_TEMPLATE_IDS.join(', ')}`,
    ]);
  }
  const notes: string[] = [];
  const run = preparePack(storyboardOf(request, notes), vendor);
  if (run.shots.length === 0) {
    throw new MediaRefusedError('promptpack', [`no shot in the selection has a prompt for ${template.displayName} yet`]);
  }
  const json = renderPromptPack(run, 'json');
  const markdown = renderPromptPack(run, 'markdown');
  const csv = renderPromptPack(run, 'csv');
  if (!json.ok || !markdown.ok || !csv.ok) {
    throw new MediaRefusedError(
      'promptpack',
      json.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message),
    );
  }
  return {
    files: [
      { name: fileNameFor(vendor, 'json'), mimeType: JSON_MIME, text: json.text },
      { name: fileNameFor(vendor, 'markdown'), mimeType: 'text/markdown;charset=utf-8', text: markdown.text },
      { name: fileNameFor(vendor, 'csv'), mimeType: CSV_MIME, text: csv.text },
    ],
    blockCount: run.shots.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...notes, ...json.issues.map((issue) => `${issue.severity}: ${issue.message}`)],
  };
}
