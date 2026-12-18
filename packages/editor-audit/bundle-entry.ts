/**
 * The §10 extension set, mounted for the **bundle audit** and nothing else: the entry `vite build` compiles so the
 * preflight can grep the emitted bundle for Tiptap Cloud / Pro network calls, which turns §2's "fully offline, zero cloud
 * calls" from a policy into a measured fact. It mounts no view and is not imported by the app (`@caotang/editor` is the
 * editor).
 */
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { CharacterCount, Dropcursor, Gapcursor, Placeholder, UndoRedo } from '@tiptap/extensions';
import { ChangeSet } from '@tiptap/pm/changeset';
import { diffMatchPatch } from './src/dmp-lazy.js';

/**
 * §10's extension set, typed by inference because `Image` and `Link` do not satisfy the base `Extension` class's
 * `this`-typed signatures. StarterKit is mounted whole (its 23 parts share one exact version, which enforces §2's
 * single-version policy), with `underline` disabled because §3.2 has no such mark.
 */
export const extensionSet = [
  StarterKit.configure({ underline: false }),
  Link,
  Image,
  Placeholder.configure({ placeholder: 'Begin the scene…' }),
  Dropcursor,
  Gapcursor,
  // §10's "History/UndoRedo (Lane 1)": the v3 export name is `UndoRedo`.
  UndoRedo,
  CharacterCount,
];

/** §8's changeset module and the lazy `diff-match-patch`, referenced so the audit covers everything the editor ships. */
export const anchorLadder = {
  changeset: ChangeSet,
  diffMatchPatch,
};

/** The extension list built headless (`element: null`), so every extension's setup code is really in the bundle. */
export const buildHeadlessEditor = (): Editor =>
  new Editor({
    element: null,
    extensions: extensionSet,
    content: '<p>audit</p>',
  });

export const mountedExtensionNames = (): string[] => {
  const editor = buildHeadlessEditor();
  const names = editor.extensionManager.extensions.map((extension) => extension.name);
  editor.destroy();
  return names;
};

/** A reachable call to the lazy loader, without which the dynamic import is elided and its chunk comes out empty. */
export const loadAnchorLadderDiff = (): Promise<unknown> => diffMatchPatch();
