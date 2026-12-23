/**
 * **Import Scrivener project…** through the shared preview (#275): the `.scrivx` binder becomes the proposed nested tree,
 * `content.rtf` documents become prose, synopses, notes, labels, statuses and keywords land on their nodes, and PDFs/media are
 * named losses with optional Research stubs. Nothing is written until Import, which commits one `binder.importTree`.
 */
/* lingui-set comment="The Scrivener import. Interpolated values: file (the file's name), title, count, value and size." */

import { plural, t } from '@lingui/core/macro';
import type { ScrivenerImport } from '@caotang/import-scrivener';
import { openZip } from '@caotang/import-read/zip';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewBlock, PreviewChip, PreviewOption, PreviewPicture, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { FolderFiles, ReaderOpen } from './reader-protocol.js';
import { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } from './scrivener-members.js';
import { flattenTree } from './shape.js';
import { NO_SETTINGS, emptyPlan, picturesOption, wordsIn } from './source-factory.js';
import {
  COLLECTIONS_OPTION,
  DATE_DAYS_OPTION,
  MEDIA_STUBS_OPTION,
  PICTURES_OPTION,
  SNAPSHOTS_OPTION,
  SNAPSHOT_CAP_CHIP,
  TRASH_OPTION,
  codexCandidates,
  codexChipId,
  codexRowsFor,
  colorMap,
  convertProject,
  countPreviewDocuments,
  dateAnchor,
  dedupeLosses,
  includedSnapshotKeys,
  keptSnapshots,
  projectNodes,
  scrivenerErrorText,
  scrivenerLossText,
  scrivenerPictures,
  snapshotDocuments,
  snapshotLossIncluded,
  snapshotResearch,
  snapshotTotals,
  withoutMappedCodexFolders,
} from './scrivener-project.js';

const PROJECT_CHIP = 'scrivener-project';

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



  const convert = convertProject;
  const pictures = (): PreviewPicture[] => scrivenerPictures(current);

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const blocks: PreviewBlock[] = [];
    const read = current;
    if (read === null) return emptyPlan();
    const withPictures = settings.options[PICTURES_OPTION] !== false;
    const candidates = codexCandidates(read);
    const manuscriptNodes = withoutMappedCodexFolders(read.manuscript, candidates, settings);
    const researchNodes = withoutMappedCodexFolders(read.research, candidates, settings);
    const trashNodes = withoutMappedCodexFolders(read.trashNodes, candidates, settings);
    const anchor = settings.options[DATE_DAYS_OPTION] === true ? dateAnchor(manuscriptNodes) : undefined;
    const manuscript = convert(manuscriptNodes, blocks, false, withPictures, settings, anchor, true);
    const research = convert([...researchNodes, ...snapshotResearch(read, settings)], blocks, true, withPictures, settings, anchor, false);
    const trash = convert(settings.options[TRASH_OPTION] === true ? trashNodes : [], blocks, true, withPictures, settings, anchor, false);
    const media = [...manuscript.media, ...research.media, ...trash.media];
    const tree = [...manuscript.nodes, ...research.nodes, ...trash.nodes, ...(settings.options[MEDIA_STUBS_OPTION] === false ? [] : media)];
    const comments = tree.reduce((sum, node) => sum + ((node.notes?.match(/\n\n/g)?.length ?? 0) + (node.notes === undefined || node.notes === '' ? 0 : 1)), 0);
    const footnotes = blocks.reduce((sum, block) => sum + (block.text.match(/^\[\^[^\]]+]:/gm)?.length ?? 0), 0);
    const trashDocumentIds = new Set(flattenTree(read.trashNodes).map((node) => node.id));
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
      ...(read.targets?.draftWords === undefined ? {} : { goals: [{ target: read.targets.draftWords, ...(read.targets.deadline === undefined ? {} : { deadline: read.targets.deadline }) }] }),
      losses: dedupeLosses(read.losses.filter((loss) => snapshotLossIncluded(loss, settings, trashDocumentIds)).map((loss) => ({ message: scrivenerLossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) }))),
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
    chips: (): readonly PreviewChip[] => [
      ...(projects.length < 2 ? [] : [{
        id: PROJECT_CHIP,
        label: t`Project`,
        value: loadedProject ?? '',
        options: projects.map((path) => ({ value: path, label: path.replace(/\.scrivx$/i, '') })),
      }]),
      ...(current !== null && snapshotTotals(current).count === 0 ? [] : [{
        id: SNAPSHOT_CAP_CHIP,
        label: t`Snapshots per document`,
        value: 'all',
        options: [
          { value: 'all', label: t`All` },
          { value: '1', label: t`Newest 1` },
          { value: '2', label: t`Newest 2` },
          { value: '3', label: t`Newest 3` },
          { value: '5', label: t`Newest 5` },
          { value: '10', label: t`Newest 10` },
        ],
      }]),
      ...codexCandidates(current).map((candidate) => {
        const title = candidate.node.title;
        return {
          id: codexChipId(candidate.node.id),
          label: t`“${title}” folder`,
          value: candidate.kind,
          options: [
            { value: 'character', label: t`Codex characters` },
            { value: 'place', label: t`Codex places` },
            { value: 'item', label: t`Codex items` },
            { value: 'research', label: t`Research` },
            { value: 'skip', label: t`Skip` },
          ],
        };
      }),
    ],
    options: (): PreviewOption[] => {
      const read = current;
      if (read === null) return [];
      const mediaCount = plan({ chips: {}, options: { [TRASH_OPTION]: true, [MEDIA_STUBS_OPTION]: true } }).tree.filter((node) => node.id.startsWith('scrivener-media-')).length;
      const trashCount = read.trash;
      const collectionCount = read.collections.length;
      const dateCount = flattenTree(read.manuscript).filter((node) => node.type === 'text').reduce((sum, node) => sum + node.customMetadata.filter((field) => field.type === 'Date').length, 0);
      const snapshots = snapshotTotals(read);
      const snapshotOptionCount = snapshots.count;
      const snapshotOptionWords = formatCount(snapshots.words);
      return [
        ...(snapshots.count === 0 ? [] : [{ id: SNAPSHOTS_OPTION, label: plural(snapshotOptionCount, { one: 'Import # snapshot', other: 'Import # snapshots' }), checked: true, detail: t`${snapshotOptionWords} words.` }]),
        ...(trashCount === 0 ? [] : [{ id: TRASH_OPTION, label: plural(trashCount, { one: 'Import Trash (# document)', other: 'Import Trash (# documents)' }), checked: false }]),
        ...(collectionCount === 0 ? [] : [{ id: COLLECTIONS_OPTION, label: plural(collectionCount, { one: 'Import # collection as keywords', other: 'Import # collections as keywords' }), checked: true }]),
        ...(dateCount === 0 ? [] : [{ id: DATE_DAYS_OPTION, label: plural(dateCount, { one: 'Derive story days from # date field', other: 'Derive story days from # date fields' }), checked: false }]),
        ...(mediaCount === 0 ? [] : [{ id: MEDIA_STUBS_OPTION, label: plural(mediaCount, { one: 'Keep a Research stub for # media file', other: 'Keep Research stubs for # media files' }), checked: true }]),
        ...picturesOption(PICTURES_OPTION, pictures()),
      ];
    },
    plan,
    fields: () => {
      const rows = current === null ? [] : projectNodes(current, true);
      const statuses = rows.flatMap((node) => node.status === undefined ? [] : [node.status]);
      const labels = rows.flatMap((node) => node.label === undefined ? [] : [node.label]);
      return [
        ...(statuses.length === 0 ? [] : [{ key: 'Status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const }]),
        ...(labels.length === 0 ? [] : [{ key: 'Label', count: labels.length, samples: [...new Set(labels)], suggested: 'label' as const }]),
      ];
    },
    codexRows: (settings) => codexRowsFor(current, settings ?? NO_SETTINGS),
    pictures,
    picturesOption: PICTURES_OPTION,
    metadata: () => ({ title: current?.title ?? '' }),
    scanExtra: (settings): ScanExtra[] => {
      const read = current;
      if (read === null) return [];
      const nodes = projectNodes(read, settings.options[TRASH_OPTION] === true);
      const titles = nodes.map((node) => node.title);
      const synopses: ScanExtra[] = nodes.flatMap((node) => (node.synopsis === undefined ? [] : [{ label: t`Synopsis of “${{ title: node.title }}”`, text: node.synopsis }]));
      const custom: ScanExtra[] = nodes.flatMap((node) => [
        ...(node.customMetadata.length === 0 ? [] : [{ label: t`Custom metadata of “${{ title: node.title }}”`, text: node.customMetadata.map((field) => `${field.title}: ${field.value}`).join('\n') }]),
        ...(node.references.length === 0 ? [] : [{ label: t`References of “${{ title: node.title }}”`, text: node.references.map((reference) => `${reference.title} ${reference.destination ?? reference.binderId ?? ''}`).join('\n') }]),
      ]);
      const collectionNames = [...new Set(read.collections.map((collection) => collection.title))];
      const snapshotTitles = keptSnapshots(read, settings).flatMap(({ kept }) => kept.map((snapshot) => `${snapshot.title} — ${snapshot.date}`));
      const snapshotScanKeys = includedSnapshotKeys(read, settings);
      const importedScanExtras = read.scanExtra.filter((part) => part.snapshotKey === undefined || snapshotScanKeys.has(part.snapshotKey));
      return [
        ...custom,
        ...(collectionNames.length === 0 ? [] : [{ label: t`Scrivener collections`, text: collectionNames.join('\n') }]),
        ...(titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }]),
        ...(snapshotTitles.length === 0 ? [] : [{ label: t`Snapshot titles`, text: snapshotTitles.join('\n') }]),
        ...synopses,
        ...importedScanExtras.map((part) => ({ label: part.where, text: part.text })),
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
      const snapshotTotal = snapshotTotals(read);
      const snapshotDocs = snapshotDocuments(preview.tree);
      const snapshotIncluded = snapshotDocs.length;
      const snapshotWords = snapshotDocs.reduce((sum, node) => sum + node.words, 0);
      if (snapshotIncluded > 0) lines.push(plural(snapshotIncluded, { one: '# Scrivener snapshot becomes a Research document', other: '# Scrivener snapshots become Research documents' }));
      const snapshotWordText = formatCount(snapshotWords);
      if (snapshotIncluded > 0) lines.push(t`Snapshot text carries ${snapshotWordText} words.`);
      const snapshotSkipped = snapshotTotal.count - snapshotIncluded;
      if (snapshotSkipped > 0) lines.push(plural(snapshotSkipped, { one: '# snapshot stays out by the preview choice', other: '# snapshots stay out by the preview choice' }));
      if (read.templateSheets > 0) { const templateCount = read.templateSheets; lines.push(plural(templateCount, { one: '# Template Sheet stays out', other: '# Template Sheets stay out' })); }
      if (read.trash > 0) { const trashCount = read.trash; lines.push(plural(trashCount, { one: '# Trash document stays out unless the option is chosen', other: '# Trash documents stay out unless the option is chosen' })); }
      if (read.collections.length > 0) { const collectionCount = read.collections.length; lines.push(plural(collectionCount, { one: '# collection becomes collection keywords when the option is on', other: '# collections become collection keywords when the option is on' })); }
      if (read.savedSearches > 0) { const searchCount = read.savedSearches; lines.push(plural(searchCount, { one: '# saved search stays out; its query is not in the project file', other: '# saved searches stay out; their queries are not in the project file' })); }
      if (read.targets?.draftWords !== undefined) lines.push(read.targets.deadline === undefined ? t`The project word target becomes a manuscript goal.` : t`The project word target becomes a manuscript goal with its deadline.`);
      if (read.targets?.sessionWords !== undefined) lines.push(t`The Scrivener session target stays out; Caotang's daily target is an app setting.`);
      if (read.documentTargets > 0) { const targetCount = read.documentTargets; lines.push(plural(targetCount, { one: '# document word target stays out in this version', other: '# document word targets stay out in this version' })); }
      if (read.placeholders > 0) { const placeholderCount = read.placeholders; lines.push(plural(placeholderCount, { one: '# Scrivener placeholder is kept as text', other: '# Scrivener placeholders are kept as text' })); }
      if (read.writingHistory) lines.push(t`Scrivener writing history stays out; Caotang keeps its own session history after the import.`);
      return [{ heading: t`Scrivener`, label: t`What the project carried`, lines }];
    },
    importLabel: (preview, settings) => {
      const rows = settings === undefined || current === null ? [] : codexRowsFor(current, settings);
      const count = countPreviewDocuments(preview.tree) + rows.filter((row) => row.page !== undefined).length;
      return count === 0 ? t`Import` : plural(count, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}

/** A zipped `.scriv` project. */
export function scrivenerZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-zip', bytes });
}

/** A `.scriv` folder picked in Chromium or listed by a folder input. */
export function scrivenerFolderPreviewSource(fileName: string, files: FolderFiles): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-folder', files });
}
