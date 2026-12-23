/**
 * The text helpers every vendor template composes its prompt from. Nothing here
 * truncates: a helper that drops text would hide an over-cap prompt from the validator,
 * and silent truncation is the posture the spec rejects everywhere (§2).
 */

import type { VideoAudio, VideoPrompt } from './model.js';

/** Trims a field and collapses its whitespace into single spaces, so a vendor prompt is one paragraph. */
export function clean(text: string | undefined): string {
  return text === undefined ? '' : text.trim().replace(/\s+/g, ' ');
}

/** One sentence: the text with a full stop when it has no closing punctuation of its own. */
export function sentence(text: string): string {
  if (text === '') return '';
  return /[.!?…]["'”’)\]]*$/.test(text) ? text : `${text}.`;
}

/** The non-empty parts as sentences, joined with a space. */
export function joinSentences(parts: readonly (string | undefined)[]): string {
  return parts
    .map(clean)
    .filter((part) => part !== '')
    .map(sentence)
    .join(' ');
}

/** The non-empty parts joined with a space and no punctuation. */
export function joinWords(parts: readonly (string | undefined)[]): string {
  return parts
    .map(clean)
    .filter((part) => part !== '')
    .join(' ');
}

/** The prompt's five parts and the four audio cues, each in the normalized schema's order (§2). */
export const PROMPT_PARTS = ['camera', 'subject', 'action', 'context', 'style'] as const satisfies readonly (keyof VideoPrompt)[];
export const AUDIO_CUES = ['dialogue', 'sfx', 'ambient', 'music'] as const satisfies readonly (keyof VideoAudio)[];

function cleaned<K extends string>(keys: readonly K[], record: Partial<Record<K, string>> | undefined): Readonly<Record<K, string>> {
  return Object.fromEntries(keys.map((key) => [key, clean(record?.[key])])) as Record<K, string>;
}

/** The prompt's five cleaned parts, in the normalized schema's order. */
export function promptParts(prompt: VideoPrompt): Readonly<Record<keyof VideoPrompt, string>> {
  return cleaned(PROMPT_PARTS, prompt);
}

/** The four audio cues, cleaned. An absent cue is the empty string. */
export function audioParts(audio: VideoAudio | undefined): Readonly<Record<keyof VideoAudio, string>> {
  return cleaned(AUDIO_CUES, audio);
}

/** True when at least one audio cue has text. */
export function hasAudio(audio: VideoAudio | undefined): boolean {
  return Object.values(audioParts(audio)).some((part) => part !== '');
}

/** True when no prompt part has text. The validator reports this as `empty-prompt`. */
export function isPromptEmpty(prompt: VideoPrompt): boolean {
  return Object.values(promptParts(prompt)).every((part) => part === '');
}

/** The record without its undefined fields, in the same key order, so an unset field is absent rather than undefined. */
export function compact<T extends object>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

/** Whitespace-separated words, the unit the Veo practical ceiling is written in. */
export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}

/**
 * The distinct speaker labels in a dialogue cue, read as `NAME: line` at the start of a
 * line. This is a heuristic: a cue that names speakers some other way is not counted.
 */
export function speakersOf(dialogue: string): Set<string> {
  const speakers = new Set<string>();
  for (const match of dialogue.matchAll(/(?:^|\n)\s*([A-Z][A-Za-z.' -]{0,30}):/g)) {
    const label = match[1];
    if (label !== undefined) speakers.add(label.trim());
  }
  return speakers;
}
