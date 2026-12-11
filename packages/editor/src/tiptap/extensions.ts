/**
 * [editor-engine.md] §10: the v0.1 Tiptap extension set, aligned to §3's schema.
 *
 * `@tiptap/core` builds its schema from the extensions it is given, and the stock names (`bulletList`, `bold`, `codeBlock`, …) are
 * not §3's, which the §3.3 handler table and `serialize` read. So each extension is renamed to §3's name and given §3's content,
 * group, attributes and mark rank; `test/tiptap-schema.test.ts` compares the result with `caotangSchema`.
 *
 * - **Mark rank.** §3.2's order `em, strong, strike, code, link` decides whether nested marks save as `_**x**_` or `**_x_**`. The
 *   list order below is that rank; `Link` defaults higher than the rest, so it is lowered.
 * - **`link`** requires `href`, keeps an optional `title`, and is not inclusive. **`code`** excludes only itself and drops the
 *   `code` flag (an undefined override would fall back to Tiptap's `'_'`). **`image`** is inline with `src`, `alt` and `title`.
 *   **`list_item`** takes `block+` and the `listitem` group; **`ordered_list`** carries `start` only.
 * - **The one kept divergence**: lists are in the groups `block list`, because `isList` in `@tiptap/core` looks for `list`; the
 *   parity test asserts membership.
 *
 * The interactive extensions add behaviour and no node or mark, so the ghost (§8) takes the shape alone. There is no character count:
 * §9's counts are the store's `countBody` over the body projection, one rule with one implementation. Lane 1's history is `UndoRedo`
 * with the library defaults, 100 steps and 500 ms, which §7 calls the engine default.
 */
import { Extension } from '@tiptap/core';
import type { Extensions } from '@tiptap/core';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import type { PluginSpec } from '@tiptap/pm/state';
import Blockquote from '@tiptap/extension-blockquote';
import Bold from '@tiptap/extension-bold';
import BulletList from '@tiptap/extension-bullet-list';
import Code from '@tiptap/extension-code';
import CodeBlock from '@tiptap/extension-code-block';
import Document from '@tiptap/extension-document';
import HardBreak from '@tiptap/extension-hard-break';
import Heading from '@tiptap/extension-heading';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import Image from '@tiptap/extension-image';
import Italic from '@tiptap/extension-italic';
import Link from '@tiptap/extension-link';
import ListItem from '@tiptap/extension-list-item';
import ListKeymap from '@tiptap/extension-list-keymap';
import OrderedList from '@tiptap/extension-ordered-list';
import Paragraph from '@tiptap/extension-paragraph';
import Strike from '@tiptap/extension-strike';
import Text from '@tiptap/extension-text';
import { Dropcursor, Gapcursor, Placeholder, UndoRedo } from '@tiptap/extensions';
import { plainPasteHtml } from './paste.js';
import { DEFAULT_EDITOR_LABELS, type EditorLabels } from './labels.js';
import { EDIT_PICTURE_EVENT, aloneImages, createImageView } from './image-view.js';
import { isAppLocalSource } from './local-source.js';
import type { PictureController } from './pictures.js';
import { CaotangProvenance } from './provenance-plugin.js';
import { slashMenu } from './slash-menu.js';
import { FootnoteBehaviour, footnoteNodes } from './footnotes.js';
import type { FootnoteOrphan } from './footnotes.js';

/** The meta an accept of review marks carries, so the update it causes is not mistaken for the writer's edit (§15). */
export const REVIEW_ACCEPT = 'caotangReviewAccept';

/** The marks a container may carry on its children when the review layer is on (editor-engine §15, the library's README). */
const REVIEW_BLOCK_MARKS = 'insertion modification deletion';

/** §3.1's list item name. Tiptap's list extensions look it up by option, not by name. */
const LIST_ITEM = 'list_item';

/** An attribute the document carries for the save path (source provenance) that is never rendered nor read from HTML. */
const HIDDEN = { default: undefined, rendered: false, parseHTML: () => undefined };

export { isAppLocalSource } from './local-source.js';

type PluginProps = NonNullable<PluginSpec<unknown>['props']>;

/** A plugin that adds only props, keyed by `name`. */
const propsPlugin = (name: string, props: PluginProps): Plugin => new Plugin({ key: new PluginKey(name), props });

/** An extension that adds nothing but that plugin. */
const propsExtension = (name: string, props: PluginProps): Extension =>
  Extension.create({ name, addProseMirrorPlugins: () => [propsPlugin(name, props)] });

/**
 * §10's paste policy. The transform runs on the HTML before ProseMirror parses it, so no block or image the clipboard carries reaches
 * the schema. Only the focus document pastes, so the ghost does not carry it.
 */
const CaotangPaste = propsExtension('caotangPaste', { transformPastedHTML: plainPasteHtml });

/** Ctrl+Home and Ctrl+End (with Shift, extending the selection) go to the document's ends. */
const DocumentBoundaryKeys = propsExtension('caotangDocumentBoundaryKeys', {
  handleKeyDown(view, event) {
    if (event.isComposing || view.composing || !event.ctrlKey || event.metaKey || event.altKey) return false;
    if (event.key !== 'Home' && event.key !== 'End') return false;
    const { state } = view;
    const boundary = event.key === 'Home' ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
    const selection = event.shiftKey ? TextSelection.between(state.selection.$anchor, boundary.$head) : boundary;
    const moved = !selection.eq(state.selection);
    view.dispatch(state.tr.setSelection(selection).scrollIntoView());
    // A transaction that leaves the model's selection where it was writes nothing to the DOM, and the DOM caret can
    // still be where a native click put it while the library has not read that click yet. The handler has taken the
    // command over, so it puts the DOM caret at the boundary itself rather than leaving the writer's key undone (#665).
    if (!moved) view.focus();
    return true;
  },
});

/**
 * Everything a picture needs beyond the node: the files a drop or a paste carries, the slash menu, the mark on an image that is
 * alone in its paragraph, and Enter on a selected picture to open its settings.
 */
const CaotangPictures = (controller: PictureController, labels: EditorLabels): Extension =>
  Extension.create({
    name: 'caotangPictures',
    addProseMirrorPlugins() {
      return [
        ...controller.plugins(),
        aloneImages(),
        slashMenu(controller, labels),
        propsPlugin('caotangPictureKeys', {
          handleKeyDown(view, event) {
            const { selection } = view.state;
            if (event.key !== 'Enter' || !('node' in selection)) return false;
            const picked = (selection as { node: { type: { name: string } } }).node;
            if (picked.type.name !== 'image') return false;
            view.nodeDOM(selection.from)?.dispatchEvent(new Event(EDIT_PICTURE_EVENT));
            return true;
          },
        }),
      ];
    },
  });

/**
 * Which instance the set is for. `focus` is the editable document and carries the
 * interactive extensions; `ghost` is the read-only preview (§8) and carries only
 * what shapes the document.
 */
export type CaotangRole = 'focus' | 'ghost';

export interface CaotangExtensionOptions {
  /** Default `focus`. */
  role?: CaotangRole;
  /** The empty-document hint (§10's Placeholder). Focus only. */
  placeholder?: string;
  /** The editor's own words; the app passes its translated set, and the package's English defaults fill any it leaves out. */
  labels?: Partial<EditorLabels>;
  /**
   * The pictures the editor may show and insert (`createPictureController`). Without it an app-local image is an `<img>` the page
   * resolves itself, and there is no insert path: the headless callers and the ghost take that.
   */
  pictures?: PictureController;
  /**
   * Let the containers carry the three review marks as block marks (§15), so a whole inserted or deleted paragraph or list item can be
   * marked. Only the lazily loaded review layer (`suggestions.ts`) passes it, together with the marks it adds.
   */
  reviewMarks?: boolean;
  /**
   * #270: the writer deleted the last marker of these notes, which are kept. The app asks whether they go too
   * (`deleteFootnoteNote`). Focus only.
   */
  onFootnoteOrphaned?: (orphans: readonly FootnoteOrphan[]) => void;
  /**
   * The app's labels as they are now, over `labels`, for the words a mounted editor can change in place (the footnote names, on a
   * language switch). Focus only.
   */
  currentLabels?: () => Partial<EditorLabels>;
}

/**
 * The §10 set, aligned to §3. Returns a fresh array of fresh extension instances on
 * every call, because two editors must not share one configured instance.
 */
export const caotangExtensions = (options: CaotangExtensionOptions = {}): Extensions => {
  const role: CaotangRole = options.role ?? 'focus';
  const labels: EditorLabels = { ...DEFAULT_EDITOR_LABELS, ...options.labels };
  const currentLabels = options.currentLabels;
  const blockMarks = options.reviewMarks === true ? { marks: REVIEW_BLOCK_MARKS } : {};
  // The schema-shaping half. Its order is the mark rank: `Italic` precedes `Bold`
  // and `Strike` precedes `Code`, because the list is what the stable priority sort
  // keeps. Changing this order changes which way nested marks save.
  const pictures = options.pictures;
  const shape: Extensions = [
    // The source-provenance map (source-provenance.ts) rides on the document; it is never rendered. With the review layer the
    // containers also carry the review marks as block marks (§15). §3.1 (#270): the notes are the document's tail.
    Document.extend({
      content: 'block+ footnote_definition*',
      ...blockMarks,
      addAttributes() {
        return { provenance: HIDDEN };
      },
    }),
    Paragraph,
    Text,
    Heading,
    Blockquote.extend(blockMarks),
    BulletList.extend({ name: 'bullet_list', defining: true, ...blockMarks }).configure({ itemTypeName: LIST_ITEM }),
    OrderedList.extend({
      name: 'ordered_list',
      defining: true,
      ...blockMarks,
      addAttributes() {
        return { start: { default: 1 } };
      },
    }).configure({ itemTypeName: LIST_ITEM }),
    ListItem.extend({ name: LIST_ITEM, group: 'listitem', content: 'block+', defining: false, ...blockMarks }),
    HorizontalRule.extend({ name: 'horizontal_rule' }),
    CodeBlock.extend({ name: 'code_block' }),
    HardBreak.extend({ name: 'hard_break' }),
    Italic.extend({ name: 'em' }),
    Bold.extend({ name: 'strong' }),
    Strike,
    Code.extend({ name: 'code', code: false, excludes: 'code' }),
    Link.extend({
      // Lowered below the default so it ranks after `code`, as §3.2 lists it.
      priority: 50,
      inclusive: false,
      addAttributes() {
        return { href: { isRequired: true }, title: { default: null }, prov: HIDDEN };
      },
    }).configure({ openOnClick: false, autolink: false, linkOnPaste: false }),
    Image.extend({
      addAttributes() {
        return {
          src: { isRequired: true },
          alt: { default: null },
          title: { default: null },
          prov: HIDDEN,
        };
      },
      // With a picture port the view resolves the bytes, so a picture the project holds shows and one it does not has a placeholder.
      ...(pictures === undefined ? {} : { addNodeView: () => createImageView({ port: pictures.port, labels }) }),
      // Tiptap's default renders `<img src>` for every source, and the browser fetches
      // that source when the view is shown. Only app-local sources become an image here;
      // the rest render as their alt text, which is inert (`isAppLocalSource`).
      renderHTML({ HTMLAttributes }) {
        const src = typeof HTMLAttributes['src'] === 'string' ? HTMLAttributes['src'] : '';
        if (isAppLocalSource(src)) return ['img', HTMLAttributes];
        const alt = typeof HTMLAttributes['alt'] === 'string' ? HTMLAttributes['alt'] : '';
        return ['span', { class: 'caotang-image-placeholder' }, alt.length > 0 ? alt : labels.image];
      },
    }).configure({ inline: true }),
    ...footnoteNodes(blockMarks, labels),
  ];
  if (role === 'ghost') return shape;
  return [
    ...shape,
    CaotangProvenance,
    ListKeymap.configure({
      listTypes: [{ itemName: LIST_ITEM, wrapperNames: ['bullet_list', 'ordered_list'] }],
    }),
    Dropcursor,
    Gapcursor,
    Placeholder.configure({ placeholder: options.placeholder ?? labels.placeholder }),
    UndoRedo,
    CaotangPaste,
    DocumentBoundaryKeys,
    ...(pictures === undefined ? [] : [CaotangPictures(pictures, labels)]),
    FootnoteBehaviour.configure({
      onOrphaned: options.onFootnoteOrphaned,
      words: currentLabels === undefined ? undefined : () => ({ ...DEFAULT_EDITOR_LABELS, ...currentLabels() }),
    }),
  ];
};
