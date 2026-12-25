/**
 * A picked bundle the reader refused, in the writer's own words (extensions.md §3 step 2): the bundle reader's refusal
 * sentence, translated for the interface, so the reason sits where the review card would have been instead of only on the
 * status line a Settings dialog covers.
 */

import { t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';

import type { ExtensionLoadError } from '@caotang/extensions';

/* lingui-set comment="Extension refusal copy. Interpolated values: message, permission, part, limit, path, why, folder, minVersion and reason are the bundle reader's own refusal details." */

/** A refusal or a reason, as a sentence with its full stop. */
export function sentenceOf(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/**
 * The bundle reader's refusal as the sentence the writer reads: the same words the reader's own `loadErrorText` gives
 * it in English, translated where the interface language has a translation. Every value the bundle supplied is isolated,
 * as the review card isolates its text, so a path or message from the bundle cannot reorder the sentence around it (i18n.md
 * §5.3).
 */
export function loadErrorSentence(error: ExtensionLoadError): string {
  return sentenceOf(loadErrorWords(error));
}

/** One reader error in the reader's words, as a translatable message. */
function loadErrorWords(error: ExtensionLoadError): string {
  switch (error.code) {
    case 'bad_manifest':
      return t`the manifest is not a bundle manifest: ${{ message: isolate(error.message) }}`;
    case 'unsupported_permission':
      return t`the bundle asks for “${{ permission: isolate(error.permission) }}”, which this build does not support`;
    case 'undeclared':
      return t`the bundle carries ${{ part: isolate(error.part) }} but does not declare the “${{ permission: isolate(error.permission) }}” permission`;
    case 'too_large':
      return t`the bundle is over the ${{ limit: isolate(error.limit) }} limit`;
    case 'not_text':
      return t`“${{ path: isolate(error.path) }}” is not a UTF-8 text file`;
    case 'bad_path':
      return t`“${{ path: isolate(error.path) }}” is not a safe path inside a bundle: ${{ why: isolate(error.why) }}`;
    case 'bad_skill':
      return t`the skill “${{ folder: isolate(error.folder) }}” is not a readable skill: ${{ message: isolate(error.message) }}`;
    case 'bad_mcp':
      return t`the suggested servers are not readable: ${{ message: isolate(error.message) }}`;
    case 'needs_newer_caotang':
      return t`the bundle needs Caotang ${{ minVersion: isolate(error.minVersion) }} or newer`;
    case 'known_bad':
      return t`this bundle was withdrawn: ${{ reason: isolate(error.reason) }}`;
  }
}
