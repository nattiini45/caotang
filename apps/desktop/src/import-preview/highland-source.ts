/**
 * The Highland import on the shared preview (issue #284). A `.highland` package is a zip of a customised TextBundle; the reader
 * (`@caotang/import-highland`) unzips it, routes the script to the Fountain importer and collects the `assets/` pictures. The
 * scenes become screenplay documents under their sections, and the pictures ride along in the same undo step. What the import
 * cannot keep (the bin, the revisions, the planning metadata) is reported first. **Import** commits one `binder.importTree`, the
 * pictures included; nothing is written on Cancel. The package is unzipped and parsed in the preview's `'self'` Worker host
 * (reader-host.ts), under the archive reader's size and entry caps, the host's hard timeout and the dialog's Cancel.
 *
 * Loaded on first use by the Import Highland action (ScriptImport.tsx), with the reader host, so the first load carries neither.
 */
/* lingui-set comment="The Highland import. Interpolated values: file (the file's name), count (scenes or pictures), size (megabytes), name (a section, scene or picture)" */

import { plural, t } from '@lingui/core/macro';
import type { HighlandAsset } from '@caotang/import-highland';
import { ARCHIVE_LIMITS } from '@caotang/import-read/zip';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewPicture, PreviewPlan, PreviewSettings } from './model.js';
import { screenplayScriptPlan } from './screenplay-tree.js';
import { emptyPlan, picturesOption, readerCache, replyValue, reportList } from './source-factory.js';

export const HIGHLAND_OPTIONS = { pictures: 'pictures' } as const;

/**
 * The refs the source gives its pictures: `import:` tokens of its own numbering (import-preview.md §5). A package's path may hold
 * spaces or other characters the command's ref alphabet does not allow (`IMPORT_TREE_REF_PATTERN`), and a long path may pass its
 * length limit, so the token never carries the path: the path stays the picture's display name.
 */
const ASSET_PREFIX = 'import:';

/** One asset's token, its path inside the package and the name the report shows. */
interface AssetToken {
  readonly path: string;
  readonly ref: string;
  readonly name: string;
}

function tokensOf(assets: readonly HighlandAsset[]): AssetToken[] {
  return assets.map((asset, index) => ({ path: asset.path, ref: `${ASSET_PREFIX}highland-image-${index}`, name: asset.path.slice('assets/'.length) }));
}

/** Why a file of this size is not read at all, before its bytes are loaded; undefined when the archive reader takes it. */
export function highlandSizeRefusal(fileName: string, size: number): string | undefined {
  if (size <= ARCHIVE_LIMITS.maxArchiveBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as Highland: the import reads files up to ${{ size: formatCount(ARCHIVE_LIMITS.maxArchiveBytes / (1024 * 1024)) }} MB.`;
}

/** How many missing pictures the report names before it counts the rest. */
const NAMED_LIMIT = 20;

/** An image whose path points into the package's `assets/` folder, with `./` or `../` in front of it as Highland writes them. */
const ASSET_IMAGE = /!\[([^\]]*)\]\((?:\.{1,2}\/)*assets\/([^)]+)\)/g;

/**
 * A scene's body with the package's picture references rewritten to the import's own tokens. A picture the package does not carry,
 * and every picture when the writer leaves them out, keeps its alt text: an `import:` ref with no picture behind it would be a
 * token that resolves to nothing in the writer's screenplay.
 */
function rewriteAssetRefs(body: string, byPath: ReadonlyMap<string, AssetToken>, missing: Map<string, string>, pictures: boolean): string {
  return body.replace(ASSET_IMAGE, (_whole, alt: string, name: string) => {
    const path = `assets/${name}`;
    const held = byPath.get(path);
    if (held === undefined) {
      missing.set(path, alt);
      return alt;
    }
    return pictures ? `![${alt}](${held.ref})` : alt;
  });
}

function pictureLossesOf(tokens: readonly AssetToken[], missing: ReadonlyMap<string, string>, pictures: boolean): string[] {
  const named = [...missing.keys()].slice(0, NAMED_LIMIT);
  const rest = missing.size - named.length;
  const total = missing.size;
  const paths = named.join(', ');
  const leftOut = tokens.length;
  return [
    ...(total === 0
      ? []
      : [
          rest > 0
            ? t`${{ paths }} and ${{ count: formatCount(rest) }} more ${plural(total, { one: 'picture is named', other: 'pictures are named' })} in the script but not carried in the package; the words beside each one are kept.`
            : t`${{ paths }} ${plural(total, { one: 'is named', other: 'are named' })} in the script but not carried in the package; the words beside each one are kept.`
        ]),
    ...(!pictures && leftOut > 0
      ? [t`${{ count: formatCount(leftOut) }} ${plural(leftOut, { one: 'picture is', other: 'pictures are' })} left out, as you chose; the words beside each one are kept.`]
      : []),
  ];
}

/** The Highland file in the preview, read in the Worker. */
export function highlandPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  const cache = readerCache({
    fileName,
    open: { kind: 'open', reader: 'highland', bytes },
    read: async (host, _settings, signal) =>
      replyValue(await host.read({ kind: 'read', reader: 'highland', fileName }, signal), 'highland', t`The file could not be read as a Highland script.`, (error) => error.message),
  });

  const pictures = (): PreviewPicture[] => {
    const imported = cache.current();
    if (imported === null) return [];
    return tokensOf(imported.assets).map((token, index) => ({
      ref: token.ref,
      name: token.name,
      bytes: (imported.assets[index] as HighlandAsset).bytes.length,
      data: () => (imported.assets[index] as HighlandAsset).bytes,
    }));
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const imported = cache.current();
    if (imported === null) return emptyPlan();
    // The writer's pictures choice changes the tree itself: with the pictures left out, their references leave the bodies too.
    const withPictures = settings.options[HIGHLAND_OPTIONS.pictures] !== false;
    const tokens = tokensOf(imported.assets);
    const byPath = new Map(tokens.map((token) => [token.path, token]));
    const missing = new Map<string, string>();
    const built = screenplayScriptPlan(imported.script, {
      rewriteBody: (body) => rewriteAssetRefs(body, byPath, missing, withPictures),
      pictureTokens: tokens,
      pictures: withPictures,
    });
    const pictureLosses = pictureLossesOf(tokens, missing, withPictures);
    return {
      blocks: built.blocks,
      markers: built.markers,
      tree: built.tree,
      counts: { words: built.words, parts: built.parts, chapters: built.chapters, scenes: built.scenes, images: withPictures ? imported.assets.length : 0, comments: 0, footnotes: 0 },
      losses: [...built.losses.map((message) => ({ message })), ...imported.losses.map((message) => ({ message })), ...pictureLosses.map((message) => ({ message }))],
      flags: [],
    };
  };

  return {
    fileName,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`This Highland script becomes screenplay documents under its sections. Read what the import does not keep first.`,
    readOnly: true,
    load: cache.lifecycle.load,
    dispose: cache.lifecycle.dispose,
    chips: () => [],
    options: () => picturesOption(HIGHLAND_OPTIONS.pictures, pictures()),
    plan: (settings) => plan(settings),
    picturesOption: HIGHLAND_OPTIONS.pictures,
    pictures,
    metadata: () => ({ title: cache.current()?.title ?? '' }),
    report: () => {
      const imported = cache.current();
      if (imported === null) return [];
      return [
        ...reportList(t`Pictures`, t`Pictures from the package's assets folder`, imported.assets.map((asset) => asset.path)),
        ...reportList(t`Notes`, t`Notes`, imported.notices),
      ];
    },
    importLabel: (preview) => {
      const scenes = preview.counts.scenes;
      return plural(scenes, { one: 'Import # scene', other: 'Import # scenes' });
    },
  };
}
