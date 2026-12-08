/**
 * What an extension bundle is, as the rest of the product sees it — [extensions.md](../../../docs/architecture/extensions.md).
 *
 * A bundle is declarative: Markdown and JSON, text only. Nothing in this package evaluates, imports or runs anything a bundle
 * holds, and nothing here reads a zip, a folder or the network: the input is a map of paths to bytes, which the app side reads.
 */

import type { Skill } from '@caotang/skills';

/** The closed set of permissions a manifest may declare (extensions.md §2). The three refused ones parse, so a manifest written for a later build is refused by name rather than misread. */
export type ExtensionPermission = 'skills' | 'commands' | 'mcp' | 'hooks:check' | 'hooks:mcp' | 'macros';

/** The permissions this build supports. A manifest asking for any other is refused with the permission named (§2). */
export const SUPPORTED_PERMISSIONS: readonly ExtensionPermission[] = ['skills', 'commands', 'mcp'];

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

export type ExtensionLoadError =
  | { readonly code: 'bad_manifest'; readonly message: string }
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

/** One load error in plain words, for a refusal or a card (extensions.md §3 step 2: a refusal names the cap or the entry). */
export function loadErrorText(error: ExtensionLoadError): string {
  switch (error.code) {
    case 'bad_manifest':
      return `the manifest is not a bundle manifest: ${error.message}`;
    case 'unsupported_permission':
      return `the bundle asks for “${error.permission}”, which this build does not support`;
    case 'undeclared':
      return `the bundle carries ${error.part} but does not declare the “${error.permission}” permission`;
    case 'too_large':
      return `the bundle is over the ${error.limit} limit`;
    case 'not_text':
      return `“${error.path}” is not a UTF-8 text file`;
    case 'bad_path':
      return `“${error.path}” is not a safe path inside a bundle: ${error.why}`;
    case 'bad_skill':
      return `the skill “${error.folder}” is not a readable skill: ${error.message}`;
    case 'bad_mcp':
      return `the suggested servers are not readable: ${error.message}`;
    case 'needs_newer_caotang':
      return `the bundle needs Caotang ${error.minVersion} or newer`;
    case 'known_bad':
      return `this bundle was withdrawn: ${error.reason}`;
  }
}
