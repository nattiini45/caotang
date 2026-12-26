/**
 * A hall definition, as `hall.json` holds it (halls.md §4.2). Every human string is keyed by language subtag, with `en` required.
 */

/** A string per language; `en` is always present. */
export type Localized = Readonly<Record<string, string>>;

export interface HallTitle {
  readonly name: string;
  readonly blurb: string;
}

export const HALL_VIEWS = ['write', 'board', 'timeline', 'codex', 'pictures'] as const;
export const HALL_NEW_KINDS = ['scene', 'chapter', 'screenplay', 'dialogue', 'storyboard', 'comic'] as const;

export type HallView = (typeof HALL_VIEWS)[number];
export type HallNewKind = (typeof HALL_NEW_KINDS)[number];

/** A hint for order, never a gate (halls.md §6). Every view, kind and format stays available. */
export interface Prominence {
  readonly views?: readonly HallView[];
  readonly newKinds?: readonly HallNewKind[];
  readonly compileFormats?: readonly string[];
}

export interface SkeletonNode {
  readonly type: 'folder' | 'document';
  readonly title: Localized;
  readonly children?: readonly SkeletonNode[];
  /** Where a top-level node goes. Folders default to the manuscript; a top-level document must say `research`. */
  readonly place?: 'manuscript' | 'research';
}

export interface StarterTerm {
  readonly id: string;
  readonly name: Localized;
  readonly color: string;
}

export interface StarterRecipe {
  readonly name: Localized;
  readonly format: string;
  readonly includeRootIds: readonly string[];
  readonly templateId?: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

/** A rule the preview offers and the apply never writes (halls.md §10, H3). Only `deny` and `ask`. */
export interface StarterRule {
  readonly effect: 'deny' | 'ask';
  readonly tool: string;
  readonly note?: string;
}

export interface StarterFilter {
  readonly name: Localized;
  readonly criteria: Readonly<Record<string, unknown>>;
}

export interface StarterGoal {
  readonly metric: 'words' | 'chars';
  readonly comparator: 'at-least' | 'at-most' | 'about';
  readonly target: number;
}

export interface StarterCodexEntry {
  readonly type: string;
  readonly title: Localized;
  readonly description?: Localized;
}

export interface StarterSkill {
  readonly name: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export interface Starter {
  readonly id: string;
  readonly titles: Readonly<Record<string, HallTitle>>;
  readonly codexTypeLabels?: Readonly<Record<string, string>>;
  readonly skeleton?: readonly SkeletonNode[];
  readonly statuses?: readonly StarterTerm[];
  readonly labels?: readonly StarterTerm[];
  readonly recipes?: readonly StarterRecipe[];
  readonly instructions?: Localized;
  /** Hook drafts in the bus's `hook.save` shape, without an id or an origin; each one is read by the bus's own reader, and the apply stamps its `hall:<id>@<version>` origin. */
  readonly hooks?: readonly Readonly<Record<string, unknown>>[];
  readonly rules?: readonly StarterRule[];
  readonly filters?: readonly StarterFilter[];
  readonly goal?: StarterGoal;
  readonly codex?: readonly StarterCodexEntry[];
  readonly skills?: readonly StarterSkill[];
  /**
   * The deterministic checks this starter suggests the writer turn on (halls.md §10, default 11). Offered, never applied: the app shows them
   * as one banner in the Findings tab, and the writer's answer is kept in app settings, because the checks a scan runs are the writer's.
   */
  readonly checks?: readonly string[];
  readonly startHere?: { readonly title: Localized; readonly body: Localized };
}

export interface HallDefinition {
  readonly hallVersion: 1;
  readonly id: string;
  readonly version: number;
  readonly titles: Readonly<Record<string, HallTitle>>;
  readonly starters: readonly Starter[];
  readonly prominence?: Prominence;
}

/** One row of `halls/index.json`: what the chooser lists before it fetches a definition. */
export interface HallIndexEntry {
  readonly id: string;
  readonly version: number;
  readonly titles: Readonly<Record<string, HallTitle>>;
  readonly starters: readonly { readonly id: string; readonly titles: Readonly<Record<string, HallTitle>> }[];
  /** The definition's file, relative to the index. */
  readonly assetUrl: string;
}

/** Why a definition was refused: the path of the offending value and one sentence about it. */
export interface HallRefusal {
  readonly path: string;
  readonly message: string;
}

export type HallResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: HallRefusal };
