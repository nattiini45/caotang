/**
 * The manifest reader (extensions.md §2): shape, the closed permission enum, and the semver the version must be.
 * Everything it refuses is a `bad_manifest` naming the field and the rule; a newer `manifestVersion` is never read as 1.
 */

import type { ExtensionManifest, ExtensionPermission } from './types.js';

/** The manifest name shape (extensions.md §2): lower-case letters, digits and hyphens, up to 64 characters, no hyphen at either end. */
export const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const PERMISSIONS: readonly ExtensionPermission[] = ['skills', 'commands', 'mcp', 'hooks:check', 'hooks:mcp', 'macros'];
const KNOWN_KEYS = ['manifestVersion', 'name', 'version', 'title', 'description', 'author', 'caotang', 'permissions'];

/** Compares two semver strings numerically, ignoring build metadata: negative when `a` is the older. */
export function compareSemver(a: string, b: string): number {
  const parts = (v: string) => (v.split('-')[0] ?? '').split('+')[0]?.split('.').map((part) => Number.parseInt(part, 10)) ?? [];
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the manifest's JSON text. `errors` collects every problem found, so one bad field does not hide another. */
export function readManifest(text: string): { readonly manifest?: ExtensionManifest; readonly errors: readonly string[] } {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { errors: ['the manifest is not JSON'] };
  }
  if (!isPlainObject(parsed)) return { errors: ['the manifest is not an object'] };
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_KEYS.includes(key)) errors.push(`the manifest key "${key}" is not one this build reads`);
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') errors.push(`the manifest key "${key}" is never allowed`);
  }
  if (parsed.manifestVersion !== 1) {
    errors.push(`manifestVersion is ${JSON.stringify(parsed.manifestVersion)}; this build reads 1`);
    return { errors };
  }
  if (typeof parsed.name !== 'string' || !NAME_PATTERN.test(parsed.name)) {
    errors.push('the name is 1 to 64 lower-case letters, digits and hyphens, starting and ending with a letter or digit');
  }
  if (typeof parsed.version !== 'string' || !SEMVER_PATTERN.test(parsed.version)) errors.push('the version is not a semver');
  if (typeof parsed.title !== 'string' || parsed.title.length === 0 || parsed.title.length > 80) errors.push('the title is 1 to 80 characters');
  if (typeof parsed.description !== 'string' || parsed.description.length > 600) errors.push('the description is at most 600 characters');
  if (parsed.author !== undefined && (typeof parsed.author !== 'string' || parsed.author.length > 80)) errors.push('the author is at most 80 characters');
  if (parsed.caotang !== undefined) {
    if (!isPlainObject(parsed.caotang)) errors.push('caotang is an object with a minVersion');
    else if (parsed.caotang.minVersion !== undefined && (typeof parsed.caotang.minVersion !== 'string' || !SEMVER_PATTERN.test(parsed.caotang.minVersion))) {
      errors.push('caotang.minVersion is not a semver');
    }
  }
  const permissions: ExtensionPermission[] = [];
  if (!Array.isArray(parsed.permissions)) {
    errors.push('permissions is a list');
  } else {
    for (const entry of parsed.permissions) {
      if (typeof entry !== 'string' || !PERMISSIONS.includes(entry as ExtensionPermission)) {
        errors.push(`the permission ${JSON.stringify(entry)} is not one this build knows`);
      } else if (!permissions.includes(entry as ExtensionPermission)) {
        permissions.push(entry as ExtensionPermission);
      }
    }
  }
  if (errors.length > 0) return { errors };
  const manifest: ExtensionManifest = {
    manifestVersion: 1,
    name: parsed.name as string,
    version: parsed.version as string,
    title: parsed.title as string,
    description: parsed.description as string,
    ...(parsed.author === undefined ? {} : { author: parsed.author as string }),
    ...(parsed.caotang === undefined ? {} : { caotang: parsed.caotang as { minVersion?: string } }),
    permissions,
  };
  return { manifest, errors: [] };
}
