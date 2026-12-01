/**
 * **Import Obsidian…** through the shared preview (import-obsidian.md, issue #281): the Obsidian vault reader
 * (`@caotang/import-obsidian`) turns a vault folder or zip into blocks, codex notes and the Longform index over the Markdown
 * reader, and the splitter source shows them. Codex notes become preview rows the writer can confirm or fix; nothing is written
 * until Import, which commits one `binder.importTree`.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts). Loaded on first use by the Import Obsidian action
 * (ManuscriptImport.tsx), with the reader host and the splitter, so the first load carries neither.
 */
/* lingui-set comment="The Obsidian import. Interpolated values: file (the file's name), count (pictures), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { ObsidianImport, ObsidianError, ObsidianOptions } from '@caotang/import-obsidian';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewChip, PreviewCodexRow, PreviewNode, PreviewOption, PreviewPicture, PreviewSettings } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';
import { splitterPreviewSource } from './splitter-source.js';

export const OBSIDIAN_CHIPS = { draft: 'obsidian-draft' } as const;
export const OBSIDIAN_OPTIONS = { pictures: 'pictures', unlisted: 'unlisted-scenes' } as const;

function optionsOf(settings: PreviewSettings): ObsidianOptions {
  const draft = Number.parseInt(settings.chips[OBSIDIAN_CHIPS.draft] ?? '', 10);
  return {
    ...(Number.isFinite(draft) ? { draftNumber: draft } : {}),
    ...(settings.options[OBSIDIAN_OPTIONS.unlisted] === true ? { unlisted: true } : {}),
  };
}

const keyOf = (settings: PreviewSettings): string => `${settings.chips[OBSIDIAN_CHIPS.draft] ?? 'highest'}|${settings.options[OBSIDIAN_OPTIONS.unlisted] === true ? 'unlisted' : 'listed'}`;

/** Why the reader stopped, in words. */
export function obsidianErrorText(error: ObsidianError): string {
  switch (error.kind) {
    case 'no-markdown':
      return t`It holds no Markdown notes.`;
    case 'archive':
      return error.message;
  }
}

/** Attach each scene's front-matter facts once, keyed by the note its leaf scene came from. */
function attachFacts(tree: readonly PreviewNode[], read: ObsidianImport): readonly PreviewNode[] {
  const attached = new Set<string>();
  const factsFor = (node: PreviewNode): PreviewNode => {
    const block = read.document.blocks[node.startBlock];
    const unit = block !== undefined && 'src' in block ? block.src?.sourceUnit : undefined;
    const leafScene = node.children === undefined && (node.role === 'scene' || node.role === 'text');
    const facts = unit === undefined || !leafScene || attached.has(unit) ? undefined : read.frontMatter[unit];
    const children = node.children === undefined ? undefined : attachFacts(node.children, read);
    if (facts === undefined) return children === undefined ? node : { ...node, children };
    if (unit !== undefined) attached.add(unit);
    const { scene, notes } = facts;
    const fields: Record<string, string | readonly string[]> = { ...(node.fields ?? {}) };
    if (scene.status !== undefined) fields['status'] = scene.status;
    if (scene.label !== undefined) fields['label'] = scene.label;
    const sceneMeta = { ...(node.sceneMeta ?? {}) };
    if (scene.pov !== undefined) sceneMeta.pov = scene.pov;
    if (scene.dayOffset !== undefined) sceneMeta.dayOffset = scene.dayOffset;
    if (scene.storyPart !== undefined) sceneMeta.storyPart = scene.storyPart;
    const withFacts = {
      ...node,
      ...(scene.synopsis === undefined ? {} : { synopsis: scene.synopsis }),
      ...(scene.keywords === undefined ? {} : { keywords: [...(node.keywords ?? []), ...scene.keywords] }),
      ...(notes === '' ? {} : { notes: node.notes === undefined || node.notes === '' ? notes : `${node.notes}

${notes}` }),
      ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }),
      ...(Object.keys(fields).length === 0 ? {} : { fields }),
    };
    return children === undefined ? withFacts : { ...withFacts, children };
  };
  return tree.map(factsFor);
}

/** An Obsidian vault folder or zip in the preview, read in the Worker. */
function makeObsidianSource(fileName: string, openReq: ReaderOpen): ImportPreviewSource {
  const host = new ReaderHost();
  let current: ObsidianImport | null = null;
  const reads = new Map<string, ObsidianImport>();

  const readAs = async (settings: PreviewSettings, signal: AbortSignal): Promise<ObsidianImport> => {
    const key = keyOf(settings);
    const held = reads.get(key);
    if (held !== undefined) {
      current = held;
      return held;
    }
    const reply = await host.read({ kind: 'read', reader: 'obsidian', options: optionsOf(settings) }, signal);
    if (reply.kind !== 'obsidian') throw new Error(t`It is not an Obsidian import.`);
    if (!reply.result.ok) throw new Error(obsidianErrorText(reply.result.error));
    reads.set(key, reply.result.value);
    current = reply.result.value;
    return reply.result.value;
  };

  const pictures = (): PreviewPicture[] => {
    const read = current;
    if (read === null) return [];
    const alts = new Map<string, string>();
    for (const block of read.document.blocks) if (block.kind === 'image' && block.alt.trim() !== '') alts.set(block.assetRef, block.alt);
    return (read.document.assets ?? []).flatMap((asset) => {
      const data = read.assetData.get(asset.ref);
      if (data === undefined) return [];
      const alt = alts.get(asset.ref);
      return [{ ref: asset.ref, name: asset.name ?? asset.ref, bytes: data.length, ...(alt === undefined ? {} : { alt }), data: () => data }];
    });
  };

  const readerChips = (): PreviewChip[] => {
    const read = current;
    if (read === null || read.drafts.length < 2 || read.longform === null) return [];
    return [{
      id: OBSIDIAN_CHIPS.draft,
      label: t`Longform draft`,
      value: String(read.longform.draftNumber),
      options: read.drafts.map((draft) => ({ value: String(draft.draftNumber), label: t`Draft ${{ number: draft.draftNumber }}: ${{ title: draft.title === '' ? t`Untitled` : draft.title }}` })),
    }];
  };

  const readerOptions = (): PreviewOption[] => {
    const read = current;
    const shown = pictures();
    const count = shown.length;
    const megabytes = shown.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000;
    const unlisted = read?.unlisted.length ?? 0;
    return [
      ...(unlisted === 0 ? [] : [{ id: OBSIDIAN_OPTIONS.unlisted, label: plural(unlisted, { one: 'Import # unlisted scene', other: 'Import # unlisted scenes' }), checked: false }]),
      ...(count === 0 ? [] : [{ id: OBSIDIAN_OPTIONS.pictures, label: plural(count, { one: 'Import # picture', other: 'Import # pictures' }), checked: true, detail: t`About ${{ size: formatCount(Math.max(0.1, Math.round(megabytes * 10) / 10)) }} MB.` }]),
    ];
  };

  const codexRows = (): PreviewCodexRow[] => {
    const read = current;
    if (read === null) return [];
    return read.codex.map((note) => ({
      id: note.path,
      name: note.name,
      type: note.type,
      ...(note.aliases.length === 0 ? {} : { aliases: [...note.aliases] }),
      ...(note.keywords.length === 0 ? {} : { keywords: [...note.keywords] }),
      ...(note.relations.length === 0 ? {} : { relations: note.relations.map((relation) => ({ target: relation.target })) }),
      description: note.body.slice(0, 200),
      page: { title: note.name, body: note.body },
    }));
  };

  const base = splitterPreviewSource({
    fileName,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      await readAs({ chips: {}, options: {} }, signal);
    },
    prepare: async (settings, signal) => {
      await readAs(settings, signal);
    },
    prepared: (settings) => reads.has(keyOf(settings)),
    dispose: () => host.dispose(),
    read: () => ({ doc: current?.document ?? { blocks: [] } }),
    readKey: (settings) => `obsidian|${keyOf(settings)}`,
    readerChips,
    readerOptions,
    picturesOption: OBSIDIAN_OPTIONS.pictures,
    pictures,
    report: () => {
      const read = current;
      if (read === null) return [];
      const r = read.resolved;
      const lines: string[] = [];
      const wikilinks = r.wikilinks;
      if (wikilinks > 0) lines.push(plural(wikilinks, { one: '# wikilink became its display text', other: '# wikilinks became their display text' }));
      const comments = r.comments;
      if (comments > 0) lines.push(plural(comments, { one: '# comment became a note', other: '# comments became notes' }));
      const highlights = r.highlights;
      if (highlights > 0) lines.push(plural(highlights, { one: '# highlight kept its text', other: '# highlights kept their text' }));
      const callouts = r.callouts;
      if (callouts > 0) lines.push(plural(callouts, { one: '# callout stayed a labelled blockquote', other: '# callouts stayed labelled blockquotes' }));
      const dataview = r.dataview;
      if (dataview > 0) lines.push(plural(dataview, { one: '# Dataview field became metadata', other: '# Dataview fields became metadata' }));
      const blockIds = r.blockIds;
      if (blockIds > 0) lines.push(plural(blockIds, { one: '# block id was removed', other: '# block ids were removed' }));
      for (const title of read.missing) lines.push(t`Listed scene “${{ title }}” was not found in the vault.`);
      const unlisted = read.unlisted.length;
      if (unlisted > 0 && !read.unlistedImported) lines.push(plural(unlisted, { one: '# unlisted scene was left out', other: '# unlisted scenes were left out' }));
      if (unlisted > 0 && read.unlistedImported) lines.push(plural(unlisted, { one: '# unlisted scene came in under Unlisted scenes', other: '# unlisted scenes came in under Unlisted scenes' }));
      if (lines.length === 0) return [];
      return [{ heading: t`Obsidian syntax`, label: t`What the import resolved`, lines }];
    },
  });

  return {
    ...base,
    codexRows,
    plan: (settings, overrides) => {
      const plan = base.plan(settings, overrides);
      const read = current;
      if (read === null) return plan;
      return { ...plan, tree: attachFacts(plan.tree, read) };
    },
  };
}

/** An Obsidian vault folder the writer picked: its files' paths, sizes and bytes. */
export function obsidianPreviewSource(fileName: string, files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[]): ImportPreviewSource {
  return makeObsidianSource(fileName, { kind: 'open', reader: 'obsidian-folder', files });
}

/** A zipped Obsidian vault. */
export function obsidianZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeObsidianSource(fileName, { kind: 'open', reader: 'obsidian-zip', bytes });
}
