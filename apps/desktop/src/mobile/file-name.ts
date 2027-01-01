/**
 * The name a generated file is staged under when the platform's picker would refuse the one the page made
 * (docs/architecture/mobile.md §6.2). It is the picker's own name rule — a plain name, no path, no control character,
 * no leading dot, at most 120 units — written as a fit rather than a refusal, so a project called `.Draft` can still
 * save its timeline picture and a long project name cannot lose its extension.
 *
 * It lives here and not in `mobile/src`, because the web build cannot import the Android package; `mobile/src/file-out.ts`
 * holds the picker's rules beside it, and `apps/desktop/test/mobile-file-name.test.ts` keeps the two answering alike.
 */

/** The longest name the platform's own picker takes without truncating it (mobile/src/file-out.ts, FileOutPlugin.java). */
const NAME_LIMIT = 120;

/** The stem a generated file gets when nothing of its own is left to call it. */
const FALLBACK_STEM = 'caotang';

/**
 * Whether a character may not appear in a file name. Written as a scan rather than a character class so the rule reads
 * as what it is — no control character, no separator — and no regex carries a control byte.
 */
function forbiddenInName(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || character === '/' || character === '\\';
}

/** The part of a name from its last dot on, when that dot separates an extension; empty when it does not. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? '' : name.slice(dot);
}

/** The first `room` UTF-16 units of a stem, cut between whole code points and never inside one. */
function cutOnCodePoints(stem: string, room: number): string {
  let cut = '';
  for (const character of stem) {
    if (cut.length + character.length > room) break;
    cut += character;
  }
  return cut;
}

/**
 * Whether the picker already takes the name as it stands: non-blank, no leading dot, nothing forbidden, within the limit
 * (mobile/src/file-out.ts, FileOutPlugin.java). Written apart from the fit so the two rules can be read side by side.
 */
function pickerTakes(name: string): boolean {
  if (name.length === 0 || name.length > NAME_LIMIT || name.trim() === '' || name.startsWith('.')) return false;
  for (const character of name) if (forbiddenInName(character)) return false;
  return true;
}

/**
 * The name to stage: a name the picker already takes comes back unchanged, so a bundle keeps the name the desktop app
 * writes. Otherwise a leading dot is dropped, a character the picker refuses becomes a dash, a name with nothing left
 * gets a fallback stem, and an over-long one is shortened between whole code points with its trailing " (…)" suffix and
 * its extension kept.
 */
export function fitFileOutName(name: string): string {
  if (pickerTakes(name)) return name;
  let cleaned = '';
  for (const character of name) cleaned += forbiddenInName(character) ? '-' : character;
  const extension = extensionOf(cleaned);
  const base = cleaned.slice(0, cleaned.length - extension.length);
  const stem = base.replace(/^[.\s]+/, '').replace(/\s+$/, '');
  const named = stem === '' ? FALLBACK_STEM : stem;
  if (named.length + extension.length <= NAME_LIMIT) return named + extension;
  // Too long: the suffix and the extension stay, and the stem in front of them is cut to what is left.
  const suffix = /\s\([^()]*\)$/.exec(named)?.[0] ?? '';
  const head = named.slice(0, named.length - suffix.length);
  const room = NAME_LIMIT - extension.length - suffix.length;
  const cut = cutOnCodePoints(head, Math.max(room, 0)).replace(/\s+$/, '');
  const fitted = (cut === '' ? FALLBACK_STEM : cut) + suffix + extension;
  // An extension longer than the whole limit cannot be kept beside anything, so the name falls back to the plain one.
  return fitted.length <= NAME_LIMIT ? fitted : FALLBACK_STEM;
}
