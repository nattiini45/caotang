/**
 * A picked bundle the reader refused, in the writer's own words (extensions.md §3 step 2): the bundle reader's refusal
 * sentence, translated for the interface, so the reason sits where the review card would have been instead of only on the
 * status line a Settings dialog covers.
 */

import { t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';

import type { ExtensionLoadError, ManifestProblem } from '@caotang/extensions';

/* lingui-set comment="Extension refusal copy. Interpolated values: message, permission, part, limit, path, why, folder, minVersion, reason, key and value are the bundle reader's own refusal details." */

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
      return t`the manifest is not a bundle manifest: ${{ message: isolate(error.problem === undefined ? error.message : manifestProblemWords(error.problem)) }}`;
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

/** One manifest validation reason in the reader's words, translated for the interface. */
function manifestProblemWords(problem: ManifestProblem): string {
  switch (problem.id) {
    case 'not_json':
      return t`the manifest is not JSON`;
    case 'not_object':
      return t`the manifest is not an object`;
    case 'unknown_key':
      return t`the manifest key ${{ key: isolate(JSON.stringify(problem.key)) }} is not one this build reads`;
    case 'forbidden_key':
      return t`the manifest key ${{ key: isolate(JSON.stringify(problem.key)) }} is never allowed`;
    case 'manifest_version':
      return t`manifestVersion is ${{ value: isolate(problem.value) }}; this build reads 1`;
    case 'name':
      return t`the name is 1 to 64 lower-case letters, digits and hyphens, starting and ending with a letter or digit`;
    case 'version':
      return t`the version is not a semver`;
    case 'title':
      return t`the title is 1 to 80 characters`;
    case 'description':
      return t`the description is at most 600 characters`;
    case 'author':
      return t`the author is at most 80 characters`;
    case 'caotang_object':
      return t`caotang is an object with a minVersion`;
    case 'caotang_min_version':
      return t`caotang.minVersion is not a semver`;
    case 'permissions_list':
      return t`permissions is a list`;
    case 'unknown_permission':
      return t`the permission ${{ permission: isolate(problem.value) }} is not one this build knows`;
    case 'missing_manifest':
      return t`the bundle has no manifest.json`;
    case 'missing_plugin_manifest':
      return t`the folder has no .claude-plugin/plugin.json`;
    case 'plugin_manifest_not_json':
      return t`.claude-plugin/plugin.json is not JSON`;
    case 'plugin_manifest_not_object':
      return t`.claude-plugin/plugin.json is not an object`;
    case 'plugin_manifest_no_name':
      return t`.claude-plugin/plugin.json has no name`;
    case 'plugin_manifest_unreadable':
      return t`the plugin manifest does not read`;
  }
}
