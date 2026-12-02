/**
 * **Import Scrivener project…** through the shared preview (#275): the `.scrivx` binder becomes the proposed nested tree,
 * `content.rtf` documents become prose, synopses, notes, labels, statuses and keywords land on their nodes, and PDFs/media are
 * named losses with optional Research stubs. Nothing is written until Import, which commits one `binder.importTree`.
 */
/* lingui-set comment="The Scrivener import. Interpolated values: file (the file's name), title, count, value and size." */

import { plural, t } from '@lingui/core/macro';
import type { ScrivenerError, ScrivenerImport, ScrivenerLoss, ScrivenerNode } from '@caotang/import-scrivener';
import { openZip } from '@caotang/import-read/zip';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewBlock, PreviewNode, PreviewOption, PreviewPicture, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';
import { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } from './scrivener-members.js';

const TRASH_OPTION = 'include-trash';
const MEDIA_STUBS_OPTION = 'media-stubs';
const PICTURES_OPTION = 'pictures';
const PROJECT_CHIP = 'scrivener-project';


function hexOfScrivenerColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  const parts = raw.trim().split(/\s+/).map((part) => Number.parseFloat(part));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part) || part < 0 || part > 1)) return undefined;
  return `#${parts.slice(0, 3).map((part) => Math.round(part * 255).toString(16).padStart(2, '0')).join('')}`;
}

function colorMap(entries: readonly { readonly name: string; readonly color?: string }[]): Record<string, string> {
  return Object.fromEntries(entries.flatMap((entry) => {
    const color = hexOfScrivenerColor(entry.color);
    return color === undefined ? [] : [[entry.name, color]];
  }));
}

const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

export function scrivenerErrorText(error: ScrivenerError): string {
  switch (error.kind) {
    case 'not-scrivener': return t`This folder or zip does not hold a Scrivener project. Choose the .scriv folder, or a zip of it.`;
    case 'ambiguous-project': return t`This archive holds more than one Scrivener project. Zip one project and import it on its own.`;
    case 'unsupported-version': return error.version === '1' ? t`This is a Scrivener 1 project. Open it once in Scrivener 3, then import the saved project.` : t`This project is not in Scrivener 3 format. Open it once in Scrivener 3, then import the saved project.`;
    case 'bad-xml': {
      const message = error.message;
      return t`This Scrivener project file could not be read: ${message}`;
    }
    case 'archive': {
      const message = error.message;
      return t`This Scrivener project could not be read: ${message}`;
    }
    case 'empty': return t`This Scrivener project carries no manuscript or research documents.`;
  }
}

export function scrivenerLossText(loss: ScrivenerLoss): string {
  const title = loss.title ?? '';
  if (loss.code === 'media') return t`“${title}” is a PDF, image or other media file; its bytes stay out.`;
  if (loss.code === 'compile-metadata') return t`Section types, compile formats and compile settings stay out.`;
  if (loss.code === 'truncated') {
    if (loss.subject === 'synopsis') return t`The synopsis of “${title}” is longer than Caotang keeps; its end is left out.`;
    if (loss.subject === 'notes') return t`The notes of “${title}” are longer than Caotang keeps; their end is left out.`;
    return t`“${title}” is too long; text after one million characters is left out.`;
  }
  if (loss.code === 'unreadable-document') return t`The text of “${title}” could not be read, so it is empty.`;
  if (loss.code === 'missing-document') return t`“${title}” names no readable document file, so it is empty.`;
  if (loss.code === 'formatting') return t`Some highlighting, colours and screenplay layout in “${title}” stay out.`;
  return loss.value ?? loss.code;
}


function dedupeLosses(losses: readonly { readonly message: string; readonly count?: number }[]): readonly { readonly message: string; readonly count?: number }[] {
  const byMessage = new Map<string, number>();
  for (const loss of losses) byMessage.set(loss.message, (byMessage.get(loss.message) ?? 0) + (loss.count ?? 1));
  return [...byMessage].map(([message, count]) => ({ message, ...(count === 1 ? {} : { count }) }));
}

function pushBodyBlocks(body: string, blocks: PreviewBlock[]): void {
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    if (line.startsWith('#')) blocks.push({ kind: 'heading', text: line.replace(/^#+\s*/, '') });
    else if (line === '***') blocks.push({ kind: 'break', text: line });
    else blocks.push({ kind: 'para', text: line });
  }
}

interface Converted {
  readonly nodes: readonly PreviewNode[];
  readonly media: readonly PreviewNode[];
  readonly scenes: number;
  readonly chapters: number;
  readonly parts: number;
  readonly pictures: number;
}

/** A Scrivener zip or folder in the preview, read in the Worker. */
export function scrivenerPreviewSource(fileName: string, openReq: ReaderOpen): ImportPreviewSource {
  const host = new ReaderHost();
  let current: ScrivenerImport | null = null;
  let projects: readonly string[] = [];
  let loadedProject: string | undefined;

  const projectPaths = async (): Promise<readonly string[]> => {
    if (openReq.reader === 'scrivener-folder') return openReq.files.filter((file) => /\.scrivx$/i.test(file.path)).map((file) => file.path);
    if (openReq.reader === 'scrivener-zip') {
      const opened = await openZip(openReq.bytes, SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded);
      return opened.ok ? opened.value.entries.filter((entry) => /\.scrivx$/i.test(entry.path)).map((entry) => entry.path) : [];
    }
    return [];
  };

  const readProject = async (projectPath: string | undefined, signal: AbortSignal): Promise<void> => {
    const reply = await host.read({ kind: 'read', reader: 'scrivener', ...(projectPath === undefined ? {} : { projectPath }) }, signal);
    if (reply.kind !== 'scrivener') throw new Error(t`It is not a Scrivener import.`);
    if (!reply.result.ok) throw new Error(scrivenerErrorText(reply.result.error));
    current = reply.result.value;
    loadedProject = projectPath;
  };

  const pictures = (): PreviewPicture[] => {
    const read = current;
    if (read === null) return [];
    return read.assets.flatMap((asset) => {
      const data = read.assetData.get(asset.ref);
      if (data === undefined) return [];
      return [{ ref: asset.ref, name: asset.name ?? asset.ref.slice('import:'.length), bytes: data.length, ...(asset.mime === undefined ? {} : {}), data: () => data }];
    });
  };

  const convert = (nodes: readonly ScrivenerNode[], blocks: PreviewBlock[], researchTop: boolean, withPictures: boolean): Converted => {
    const media: PreviewNode[] = [];
    let scenes = 0;
    let chapters = 0;
    let parts = 0;
    let picturesCount = 0;
    const make = (node: ScrivenerNode, topResearch: boolean): PreviewNode | undefined => {
      if (node.type === 'media') {
        const start = blocks.length;
        media.push({
          id: `scrivener-media-${node.id}`,
          role: 'back',
          title: node.title,
          startBlock: start,
          endBlock: start,
          words: wordsIn(`${node.synopsis ?? ''} ${node.notes ?? ''}`),
          ...(node.synopsis === undefined ? {} : { synopsis: node.synopsis }),
          ...(node.notes === undefined ? {} : { notes: node.notes }),
          place: 'research',
        });
        return undefined;
      }
      const start = blocks.length;
      const body = node.body !== undefined && !withPictures ? node.body.replace(/!\[([^\]]*)\]\(import:[^)]+\)/g, (_match, alt: string) => alt) : node.body;
      if (body !== undefined) pushBodyBlocks(body, blocks);
      const children = (node.children ?? []).flatMap((child) => {
        const made = make(child, false);
        return made === undefined ? [] : [made];
      });
      const endBlock = Math.max(start, blocks.length - 1);
      const folder = node.type === 'folder' || children.length > 0;
      const nestedFolder = (node.children ?? []).some((child) => child.type === 'folder');
      if (folder) {
        if (nestedFolder) parts += 1;
        else chapters += 1;
      } else scenes += 1;
      if (withPictures) picturesCount += (node.body?.match(/!\[[^\]]*\]\(import:/g) ?? []).length;
      return {
        id: `scrivener-${node.id}`,
        role: folder ? (nestedFolder ? 'part' : 'chapter') : 'scene',
        title: node.title,
        startBlock: start,
        endBlock,
        words: wordsIn(body ?? ''),
        ...(children.length === 0 ? {} : { children }),
        ...(body === undefined ? {} : { body }),
        ...(node.notes === undefined ? {} : { notes: node.notes }),
        ...(node.synopsis === undefined ? {} : { synopsis: node.synopsis }),
        ...(node.keywords.length === 0 ? {} : { keywords: node.keywords }),
        ...(node.status === undefined && node.label === undefined ? {} : { fields: { ...(node.status === undefined ? {} : { Status: node.status }), ...(node.label === undefined ? {} : { Label: node.label }) } }),
        ...(node.includeInCompile ? {} : { excludeFromCompile: true }),
        ...(topResearch ? { place: 'research' as const } : {}),
      };
    };
    return { nodes: nodes.flatMap((node) => {
      const made = make(node, researchTop);
      return made === undefined ? [] : [made];
    }), media, scenes, chapters, parts, pictures: picturesCount };
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const blocks: PreviewBlock[] = [];
    const read = current;
    if (read === null) return { blocks, markers: [], tree: [], counts: { words: 0, parts: 0, chapters: 0, scenes: 0, images: 0, comments: 0, footnotes: 0 }, losses: [], flags: [] };
    const withPictures = settings.options[PICTURES_OPTION] !== false;
    const manuscript = convert(read.manuscript, blocks, false, withPictures);
    const research = convert(read.research, blocks, true, withPictures);
    const trash = settings.options[TRASH_OPTION] === true ? convert(read.trashNodes, blocks, true, withPictures) : { nodes: [], media: [], scenes: 0, chapters: 0, parts: 0, pictures: 0 };
    const media = [...manuscript.media, ...research.media, ...trash.media];
    const tree = [...manuscript.nodes, ...research.nodes, ...trash.nodes, ...(settings.options[MEDIA_STUBS_OPTION] === false ? [] : media)];
    const comments = tree.reduce((sum, node) => sum + ((node.notes?.match(/\n\n/g)?.length ?? 0) + (node.notes === undefined || node.notes === '' ? 0 : 1)), 0);
    const footnotes = blocks.reduce((sum, block) => sum + (block.text.match(/^\[\^[^\]]+]:/gm)?.length ?? 0), 0);
    return {
      blocks,
      markers: [],
      tree,
      counts: {
        words: blocks.reduce((sum, block) => sum + wordsIn(block.text), 0),
        parts: manuscript.parts + research.parts + trash.parts,
        chapters: manuscript.chapters + research.chapters + trash.chapters,
        scenes: manuscript.scenes + research.scenes + trash.scenes,
        images: manuscript.pictures + research.pictures + trash.pictures,
        comments,
        footnotes,
      },
      losses: dedupeLosses(read.losses.map((loss) => ({ message: scrivenerLossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) }))),
      flags: [],
    };
  };

  return {
    fileName,
    readOnly: true,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`Scrivener structure comes from its binder. Trash stays out unless you choose it below; PDFs and media are named in the losses.`,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      projects = await projectPaths();
      await readProject(projects.length > 1 ? projects[0] : undefined, signal);
    },
    prepare: async (settings, signal) => {
      if (projects.length < 2) return;
      const chosen = settings.chips[PROJECT_CHIP];
      if (chosen !== loadedProject) await readProject(chosen, signal);
    },
    prepared: (settings) => projects.length < 2 || settings.chips[PROJECT_CHIP] === loadedProject,
    dispose: () => host.dispose(),
    chips: () => projects.length < 2 ? [] : [{
      id: PROJECT_CHIP,
      label: t`Project`,
      value: loadedProject ?? '',
      options: projects.map((path) => ({ value: path, label: path.replace(/\.scrivx$/i, '') })),
    }],
    options: (): PreviewOption[] => {
      const read = current;
      if (read === null) return [];
      const mediaCount = plan({ chips: {}, options: { [TRASH_OPTION]: true, [MEDIA_STUBS_OPTION]: true } }).tree.filter((node) => node.id.startsWith('scrivener-media-')).length;
      const shown = pictures();
      const megabytes = shown.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000;
      const trashCount = read.trash;
      const pictureCount = shown.length;
      return [
        ...(trashCount === 0 ? [] : [{ id: TRASH_OPTION, label: plural(trashCount, { one: 'Import Trash (# document)', other: 'Import Trash (# documents)' }), checked: false }]),
        ...(mediaCount === 0 ? [] : [{ id: MEDIA_STUBS_OPTION, label: plural(mediaCount, { one: 'Keep a Research stub for # media file', other: 'Keep Research stubs for # media files' }), checked: true }]),
        ...(pictureCount === 0 ? [] : [{ id: PICTURES_OPTION, label: plural(pictureCount, { one: 'Import # picture', other: 'Import # pictures' }), checked: true, detail: t`About ${{ size: formatCount(Math.max(0.1, Math.round(megabytes * 10) / 10)) }} MB.` }]),
      ];
    },
    plan,
    fields: () => {
      const rows: ScrivenerNode[] = [];
      const walk = (nodes: readonly ScrivenerNode[]): void => {
        for (const node of nodes) {
          rows.push(node);
          walk(node.children);
        }
      };
      walk(current?.manuscript ?? []);
      walk(current?.research ?? []);
      walk(current?.trashNodes ?? []);
      const statuses = rows.flatMap((node) => node.status === undefined ? [] : [node.status]);
      const labels = rows.flatMap((node) => node.label === undefined ? [] : [node.label]);
      return [
        ...(statuses.length === 0 ? [] : [{ key: 'Status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const }]),
        ...(labels.length === 0 ? [] : [{ key: 'Label', count: labels.length, samples: [...new Set(labels)], suggested: 'label' as const }]),
      ];
    },
    pictures,
    picturesOption: PICTURES_OPTION,
    metadata: () => ({ title: current?.title ?? '' }),
    scanExtra: (settings): ScanExtra[] => {
      const read = current;
      if (read === null) return [];
      const titles: string[] = [];
      const synopses: ScanExtra[] = [];
      const walk = (nodes: readonly ScrivenerNode[]): void => {
        for (const node of nodes) {
          titles.push(node.title);
          if (node.synopsis !== undefined) synopses.push({ label: t`Synopsis of “${{ title: node.title }}”`, text: node.synopsis });
          walk(node.children);
        }
      };
      walk(read.manuscript);
      walk(read.research);
      if (settings.options[TRASH_OPTION] === true) walk(read.trashNodes);
      return [
        ...(titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }]),
        ...synopses,
        ...read.scanExtra.map((part) => ({ label: part.where, text: part.text })),
      ];
    },
    termColors: () => {
      const read = current;
      if (read === null) return {};
      const labels = colorMap(read.labels);
      const statuses = colorMap(read.statuses);
      return { ...(Object.keys(statuses).length === 0 ? {} : { statuses }), ...(Object.keys(labels).length === 0 ? {} : { labels }) };
    },
    report: (preview) => {
      const read = current;
      if (read === null) return [];
      const lines: string[] = [];
      const count = preview.counts.scenes;
      if (count > 0) lines.push(plural(count, { one: '# Scrivener text document', other: '# Scrivener text documents' }));
      if (read.templateSheets > 0) { const templateCount = read.templateSheets; lines.push(plural(templateCount, { one: '# Template Sheet stays out', other: '# Template Sheets stay out' })); }
      if (read.trash > 0) { const trashCount = read.trash; lines.push(plural(trashCount, { one: '# Trash document stays out unless the option is chosen', other: '# Trash documents stay out unless the option is chosen' })); }
      return [{ heading: t`Scrivener`, label: t`What the project carried`, lines }];
    },
    importLabel: (preview) => {
      const count = preview.counts.scenes + preview.tree.filter((node) => node.place === 'research').length;
      return count === 0 ? t`Import` : plural(count, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}

/** A zipped `.scriv` project. */
export function scrivenerZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-zip', bytes });
}

/** A `.scriv` folder picked in Chromium or listed by a folder input. */
export function scrivenerFolderPreviewSource(fileName: string, files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[]): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-folder', files });
}
