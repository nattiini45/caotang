/**
 * The Fountain and Final Draft imports on the shared preview (issue #389). Both formats are parsed in the preview's Worker host,
 * under the same timeout and Cancel as every other reader; their sections and scenes become screenplay documents in the shared tree,
 * and **Import** commits one `binder.importTree`. Final Draft's optional character and place seeds appear in the shared codex section,
 * unticked as before, and its scene colours are offered as labels through the shared field mapping.
 */

/* lingui-set comment="The Fountain and Final Draft imports. Interpolated values: file (the file's name), count (a number of scenes, sections or bytes), limit (a size or character limit), name (a section or scene)" */

import { plural, t } from '@lingui/core/macro';
import { IMPORT_TREE_NODES_MAX, SCREENPLAY_IMPORT_TEXT_MAX } from '@caotang/bus';
import { colourName, describeFdxImport, namingScene, type FdxCodexSeed, type FdxImportedScript, type ImportedScript } from '@caotang/screenplay';

import { seedFlagged } from '../app/import-scan.js';
import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewCodexRow, PreviewReportList } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ScreenplayReadResult } from './reader-protocol.js';
import { screenplayScriptPlan } from './screenplay-tree.js';
import { EMPTY_COUNTS } from './source-factory.js';

export type ScreenplayPreviewFormat = 'fountain' | 'fdx';

/** The byte preflight: four bytes per character covers UTF-8, and UTF-16 XML stays below it too. */
export const SCREENPLAY_IMPORT_BYTES_MAX = SCREENPLAY_IMPORT_TEXT_MAX * 4;

/** Why a file of this size is not read at all; undefined when the screenplay reader takes it. */
export function screenplaySizeRefusal(fileName: string, size: number, format: ScreenplayPreviewFormat): string | undefined {
  if (size <= SCREENPLAY_IMPORT_BYTES_MAX) return undefined;
  const formatName = format === 'fdx' ? 'FDX' : 'Fountain';
  return t`${{ file: fileName }} is too large to import as ${formatName}: the import reads files up to ${{ size: formatCount(SCREENPLAY_IMPORT_BYTES_MAX / (1024 * 1024)) }} MB.`;
}

function isFdx(_script: ImportedScript, format: ScreenplayPreviewFormat): _script is FdxImportedScript {
  return format === 'fdx';
}

function seedCite(script: FdxImportedScript, seed: FdxCodexSeed): Pick<PreviewCodexRow, 'cite'> {
  const scenes = script.nodes.flatMap((node) => node.kind === 'scene' ? [node] : []);
  const naming = namingScene(scenes, seed.name);
  if (naming === null) return {};
  const body = scenes[naming.index]?.body ?? '';
  const quote = body.slice(naming.from, naming.to);
  return quote === '' ? {} : { cite: { nodeId: `scene-${naming.index}`, quote } };
}

function seedRow(seed: FdxCodexSeed, script: FdxImportedScript): PreviewCodexRow {
  return {
    id: `${seed.type}:${seed.name.trim().toLowerCase()}`,
    name: seed.name,
    type: seed.type,
    ...(seed.description === '' ? {} : { description: seed.description }),
    ...(seedFlagged(seed) ? { includePolicy: 'manual' } : {}),
    initialAction: 'skip',
    allowUnattached: true,
    ...seedCite(script, seed),
  };
}

function fieldValue(script: ImportedScript, keyPattern: RegExp): string | undefined {
  if (script.titlePage === null) return undefined;
  for (const [key, value] of Object.entries(script.titlePage)) {
    if (keyPattern.test(key.trim().toLowerCase()) && value.trim() !== '') return value.trim();
  }
  return undefined;
}

/** The Fountain or Final Draft file in the preview, read in the Worker. */
export function screenplayPreviewSource(fileName: string, bytes: Uint8Array, format: ScreenplayPreviewFormat): ImportPreviewSource {
  const host = new ReaderHost();
  let result: ScreenplayReadResult | null = null;

  const script = (): ImportedScript => {
    if (result?.ok !== true) throw new Error(t`The script has not been read yet.`);
    return result.script;
  };

  return {
    fileName,
    title: t`Import “${{ file: fileName }}”`,
    intro: format === 'fdx'
      ? t`A Final Draft file becomes screenplay scenes under its sections, with its characters and places offered as optional codex entries.`
      : t`A Fountain file becomes screenplay scenes under its sections.`,
    readOnly: true,
    load: async (_progress, signal) => {
      await host.open({ kind: 'open', reader: 'screenplay', bytes, format }, signal);
      const reply = await host.read({ kind: 'read', reader: 'screenplay' }, signal);
      if (reply.kind !== 'screenplay') throw new Error(t`The screenplay reader returned the wrong answer.`);
      result = reply.result;
      if (!result.ok) throw new Error(result.error.message);
    },
    dispose: () => host.dispose(),
    chips: () => [],
    options: () => [],
    plan: () => {
      const imported = script();
      const built = screenplayScriptPlan(imported, {
        sceneExtras: (scene) => scene.colour === undefined ? {} : { fields: { Label: colourName(scene.colour) } },
      });
      const titlePageNotice = imported.titlePage === null
        ? []
        : [t`The title page was read but not stored: set the project title and author on the project block.`];
      return {
        blocks: built.blocks,
        markers: built.markers,
        tree: built.tree,
        counts: { ...EMPTY_COUNTS, words: built.words, parts: built.parts, chapters: built.chapters, scenes: built.scenes },
        losses: [...built.losses, ...imported.notices, ...titlePageNotice].map((message) => ({ message })),
        flags: [],
        ...(built.nodes > IMPORT_TREE_NODES_MAX
          ? { refusal: t`This selection makes ${{ count: formatCount(built.nodes) }} binder nodes, over one import's limit of ${{ limit: formatCount(IMPORT_TREE_NODES_MAX) }}. Use a smaller file.` }
          : built.tree.length === 0
            ? { refusal: t`The file holds no scene headings or sections, so there is nothing to import.` }
            : {}),
      };
    },
    fields: () => {
      const coloured = script().nodes.filter((node) => node.kind === 'scene' && node.colour !== undefined);
      if (coloured.length === 0) return [];
      const samples = [...new Set(coloured.map((node) => node.kind === 'scene' && node.colour !== undefined ? colourName(node.colour) : '').filter((name) => name !== ''))].slice(0, 3);
      return [{ key: 'Label', count: coloured.length, samples, suggested: 'label' as const }];
    },
    codexRows: () => {
      const imported = script();
      return isFdx(imported, format) ? imported.seeds.map((seed) => seedRow(seed, imported)) : [];
    },
    termColors: () => {
      const labels: Record<string, string> = {};
      for (const node of script().nodes) {
        if (node.kind === 'scene' && node.colour !== undefined) labels[colourName(node.colour)] = node.colour;
      }
      return Object.keys(labels).length === 0 ? {} : { labels };
    },
    metadata: () => {
      const imported = script();
      return {
        ...(fieldValue(imported, /^title$/) === undefined ? {} : { title: fieldValue(imported, /^title$/) }),
        ...(fieldValue(imported, /^(?:author|written by)$/) === undefined ? {} : { author: fieldValue(imported, /^(?:author|written by)$/) }),
      };
    },
    report: () => {
      const imported = script();
      if (!isFdx(imported, format)) return [];
      const lines = describeFdxImport(imported);
      return lines.length === 0 ? [] : [{ heading: t`What the import does`, label: t`What the import does`, lines } satisfies PreviewReportList];
    },
    importLabel: (plan) => plan.counts.scenes === 0 ? t`Import` : t`Import ${plural({ count: plan.counts.scenes }, { one: '# scene', other: '# scenes' })}`,
  };
}
