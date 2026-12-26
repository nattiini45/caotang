/**
 * What an extension bundle is, as the rest of the product sees it — [extensions.md](../../../docs/architecture/extensions.md).
 *
 * A bundle is declarative: Markdown and JSON, text only. Nothing in this package evaluates, imports or runs anything a bundle
 * holds, and nothing here reads a zip, a folder or the network: the input is a map of paths to bytes, which the app side reads.
 */

import type { Skill } from '@caotang/skills';

/** The closed set of permissions a manifest may declare (extensions.md §2). The three refused ones parse, so a manifest written for a later build is refused by name rather than misread. */
export const EXTENSION_PERMISSIONS = ['skills', 'commands', 'mcp', 'hooks:check', 'hooks:mcp', 'macros'] as const;

export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number];

/** The permissions in the enum this build refuses (§2): their feature has not landed in a bundle yet. */
export const REFUSED_PERMISSIONS: readonly ExtensionPermission[] = ['hooks:check', 'hooks:mcp', 'macros'];

export interface ExtensionManifest {
  readonly manifestVersion: 1;
  /** Lower-case letters, digits and hyphens, at most 64 characters, no leading or trailing hyphen; the folder name when unzipped. */
  readonly name: string;
  /** A semver version string. */
  readonly version: string;
  /** At most 80 characters, plain text. */
  readonly title: string;
  /** At most 600 characters, plain text. */
  readonly description: string;
  /** At most 80 characters; shown as an unverified author, never a verified identity. */
  readonly author?: string;
  /** An older app refuses with the version the bundle needs. */
  readonly caotang?: { readonly minVersion?: string };
  readonly permissions: readonly ExtensionPermission[];
}

/** A suggested MCP server: a name and a URL and nothing else. A token, a header or a trust flag is refused, never ignored (§6). */
export interface SuggestedServer {
  readonly name: string;
  readonly url: string;
  readonly auth: 'none' | 'bearer';
}

/** A part of a foreign bundle the import skips, named on the card with the reason (§8, and a Claude plugin's parts). */
export interface SkippedPart {
  readonly path: string;
  readonly why: string;
}

export interface ExtensionBundle {
  readonly manifest: ExtensionManifest;
  readonly skills: readonly Skill[];
  readonly servers: readonly SuggestedServer[];
  /** The README's text when the bundle carries one, shown as plain text on the card. */
  readonly readme?: string;
  /** SHA-256 over the canonical manifest plus the sorted list of path and per-file SHA-256, from the raw bytes (§3 step 5). */
  readonly pin: string;
  readonly source: 'caotang' | 'claude-plugin';
  readonly skipped: readonly SkippedPart[];
}

/**
 * Why a manifest was refused, with the value the reader names, so the app can translate the reason; `message` on the
 * error stays the reader's English fallback.
 */
export type ManifestProblem =
  | { readonly id: 'not_json' }
  | { readonly id: 'not_object' }
  | { readonly id: 'unknown_key'; readonly key: string }
  | { readonly id: 'forbidden_key'; readonly key: string }
  | { readonly id: 'manifest_version'; readonly value: string }
  | { readonly id: 'name' }
  | { readonly id: 'version' }
  | { readonly id: 'title' }
  | { readonly id: 'description' }
  | { readonly id: 'author' }
  | { readonly id: 'caotang_object' }
  | { readonly id: 'caotang_min_version' }
  | { readonly id: 'permissions_list' }
  | { readonly id: 'unknown_permission'; readonly value: string }
  | { readonly id: 'missing_manifest' }
  | { readonly id: 'missing_plugin_manifest' }
  | { readonly id: 'plugin_manifest_not_json' }
  | { readonly id: 'plugin_manifest_not_object' }
  | { readonly id: 'plugin_manifest_no_name' }
  | { readonly id: 'plugin_manifest_unreadable' };

export type ExtensionLoadError =
  | { readonly code: 'bad_manifest'; readonly message: string; readonly problem?: ManifestProblem }
  | { readonly code: 'unsupported_permission'; readonly permission: ExtensionPermission }
  | { readonly code: 'undeclared'; readonly part: 'skills' | 'mcp' | 'commands'; readonly permission: ExtensionPermission }
  | { readonly code: 'too_large'; readonly limit: string }
  | { readonly code: 'not_text'; readonly path: string }
  | { readonly code: 'bad_path'; readonly path: string; readonly why: string }
  | { readonly code: 'bad_skill'; readonly folder: string; readonly message: string }
  | { readonly code: 'bad_mcp'; readonly message: string }
  | { readonly code: 'needs_newer_caotang'; readonly minVersion: string }
  | { readonly code: 'known_bad'; readonly reason: string };

/** The caps of §3 step 2, counted on decompressed bytes. */
export const BUNDLE_BYTES_MAX = 2 * 1024 * 1024;
export const BUNDLE_SKILLS_MAX = 50;
export const EXTENSIONS_INSTALLED_MAX = 20;

type LoadErrorCode = ExtensionLoadError['code'];

const LOAD_ERROR_TEXT: { readonly [C in LoadErrorCode]: (error: Extract<ExtensionLoadError, { code: C }>) => string } = {
  bad_manifest: (error) => `the manifest is not a bundle manifest: ${error.message}`,
  unsupported_permission: (error) => `the bundle asks for “${error.permission}”, which this build does not support`,
  undeclared: (error) => `the bundle carries ${error.part} but does not declare the “${error.permission}” permission`,
  too_large: (error) => `the bundle is over the ${error.limit} limit`,
  not_text: (error) => `“${error.path}” is not a UTF-8 text file`,
  bad_path: (error) => `“${error.path}” is not a safe path inside a bundle: ${error.why}`,
  bad_skill: (error) => `the skill “${error.folder}” is not a readable skill: ${error.message}`,
  bad_mcp: (error) => `the suggested servers are not readable: ${error.message}`,
  needs_newer_caotang: (error) => `the bundle needs Caotang ${error.minVersion} or newer`,
  known_bad: (error) => `this bundle was withdrawn: ${error.reason}`,
};

/** One load error in plain words, for a refusal or a card (extensions.md §3 step 2: a refusal names the cap or the entry). */
export function loadErrorText(error: ExtensionLoadError): string {
  return (LOAD_ERROR_TEXT[error.code] as (error: ExtensionLoadError) => string)(error);
}
