/**
 * The manifest reader (extensions.md §2): shape, the closed permission enum, and the semver the version must be.
 * Everything it refuses is a `bad_manifest` naming the field and the rule; a newer `manifestVersion` is never read as 1.
 */

import { isRecord } from '@caotang/ids';

import { NAME_PATTERN } from './name-pattern.js';
import { EXTENSION_PERMISSIONS, type ExtensionManifest, type ExtensionPermission, type ManifestProblem } from './types.js';

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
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

interface ManifestIssue {
  readonly message: string;
  readonly problem: ManifestProblem;
}

function readManifestIssues(text: string): { readonly manifest?: ExtensionManifest; readonly issues: readonly ManifestIssue[] } {
  const issues: ManifestIssue[] = [];
  const add = (message: string, problem: ManifestProblem): void => {
    issues.push({ message, problem });
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { issues: [{ message: 'the manifest is not JSON', problem: { id: 'not_json' } }] };
  }
  if (!isRecord(parsed)) return { issues: [{ message: 'the manifest is not an object', problem: { id: 'not_object' } }] };
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_KEYS.includes(key)) add(`the manifest key "${key}" is not one this build reads`, { id: 'unknown_key', key });
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') add(`the manifest key "${key}" is never allowed`, { id: 'forbidden_key', key });
  }
  if (parsed.manifestVersion !== 1) {
    add(`manifestVersion is ${JSON.stringify(parsed.manifestVersion)}; this build reads 1`, { id: 'manifest_version', value: String(JSON.stringify(parsed.manifestVersion)) });
    return { issues };
  }
  if (typeof parsed.name !== 'string' || !NAME_PATTERN.test(parsed.name)) {
    add('the name is 1 to 64 lower-case letters, digits and hyphens, starting and ending with a letter or digit', { id: 'name' });
  }
  if (typeof parsed.version !== 'string' || !SEMVER_PATTERN.test(parsed.version)) add('the version is not a semver', { id: 'version' });
  if (typeof parsed.title !== 'string' || parsed.title.length === 0 || parsed.title.length > 80) add('the title is 1 to 80 characters', { id: 'title' });
  if (typeof parsed.description !== 'string' || parsed.description.length > 600) add('the description is at most 600 characters', { id: 'description' });
  if (parsed.author !== undefined && (typeof parsed.author !== 'string' || parsed.author.length > 80)) add('the author is at most 80 characters', { id: 'author' });
  if (parsed.caotang !== undefined) {
    if (!isRecord(parsed.caotang)) add('caotang is an object with a minVersion', { id: 'caotang_object' });
    else if (parsed.caotang.minVersion !== undefined && (typeof parsed.caotang.minVersion !== 'string' || !SEMVER_PATTERN.test(parsed.caotang.minVersion))) {
      add('caotang.minVersion is not a semver', { id: 'caotang_min_version' });
    }
  }
  const permissions: ExtensionPermission[] = [];
  if (!Array.isArray(parsed.permissions)) {
    add('permissions is a list', { id: 'permissions_list' });
  } else {
    for (const entry of parsed.permissions) {
      if (typeof entry !== 'string' || !(EXTENSION_PERMISSIONS as readonly string[]).includes(entry)) {
        add(`the permission ${JSON.stringify(entry)} is not one this build knows`, { id: 'unknown_permission', value: String(JSON.stringify(entry)) });
      } else if (!permissions.includes(entry as ExtensionPermission)) {
        permissions.push(entry as ExtensionPermission);
      }
    }
  }
  if (issues.length > 0) return { issues };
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
  return { manifest, issues: [] };
}

/**
 * Reads the manifest's JSON text. `errors` collects every problem found, so one bad field does not hide another;
 * `problems` carries the same issues as stable identifiers with their values.
 */
export function readManifest(text: string): { readonly manifest?: ExtensionManifest; readonly errors: readonly string[]; readonly problems: readonly ManifestProblem[] } {
  const { manifest, issues } = readManifestIssues(text);
  return {
    ...(manifest === undefined ? {} : { manifest }),
    errors: issues.map((issue) => issue.message),
    problems: issues.map((issue) => issue.problem),
  };
}
