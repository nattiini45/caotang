/**
 * The shapes a read yWriter project takes (#291): its parts, chapters and scenes, codex rows, Research documents and the
 * losses that record everything the format carries that Caotang does not import. Shared by the reader and every module
 * it composes; no DOM and no dependency.
 */

export interface Yw7Scene {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly body: string;
  readonly keywords: readonly string[];
  readonly notes: readonly string[];
  readonly status?: string;
  readonly pov?: string;
  readonly dayOffset?: number;
  /** Epoch day of a `SpecificDateTime` date, before the preview chooses its day zero. */
  readonly absoluteDay?: number;
  readonly durationDays?: number;
  readonly expectedPresent: readonly string[];
  readonly locations: readonly string[];
}

export interface Yw7Chapter {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly scenes: readonly Yw7Scene[];
}

export interface Yw7Part {
  readonly title: string;
  readonly chapters: readonly Yw7Chapter[];
}

export interface Yw7CodexRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'character' | 'location' | 'item';
  readonly aliases: readonly string[];
  readonly page: { readonly title: string; readonly body: string };
}

export interface Yw7Loss {
  readonly code: 'clock-time' | 'calendar-date' | 'sub-day-duration' | 'markup-tag' | 'markup-underline' | 'field';
  readonly message?: string;
  readonly count?: number;
  /** Machine-readable context for the preview's localised sentence. */
  readonly subject?: 'image' | 'unused-scene' | 'invalid-date' | 'research-chapter' | 'truncated-body' | 'truncated-notes' | 'truncated-title';
  readonly title?: string;
  readonly value?: string;
  readonly detail?: string;
}

export interface Yw7Research {
  readonly title: string;
  readonly body: string;
}

export interface Yw7Project {
  readonly title?: string;
  readonly author?: string;
  readonly wordTarget?: number;
  readonly wordTargetDeadline?: string;
}

export interface Yw7Import {
  readonly project: Yw7Project;
  readonly parts: readonly Yw7Part[];
  readonly codex: readonly Yw7CodexRow[];
  readonly research: readonly Yw7Research[];
  readonly losses: readonly Yw7Loss[];
}

export type Yw7Error =
  | { readonly kind: 'not-yw7' }
  | { readonly kind: 'too-large'; readonly bytes: number }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'empty' };

export type Yw7Result = { readonly ok: true; readonly value: Yw7Import } | { readonly ok: false; readonly error: Yw7Error };

/** The status names 1-5 when the caller supplies none (the file's own STATUS list is honoured first). */
export interface Yw7Labels {
  readonly status1?: string;
  readonly status2?: string;
  readonly status3?: string;
  readonly status4?: string;
  readonly status5?: string;
}

export interface Yw7ReadOptions {
  readonly labels?: Yw7Labels;
}

export const DEFAULT_YW7_STATUS = ['Outline', 'Draft', '1st Edit', '2nd Edit', 'Done'] as const;
