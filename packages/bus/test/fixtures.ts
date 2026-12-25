/**
 * A [command-bus.md §9](docs/architecture/command-bus.md) snapshot to validate
 * against — the shape of the real one, from project-format §2's worked example
 * (`docs/architecture/project-format.md` §2) so the fixtures are not invented.
 *
 * `ValidationSnapshot` is the bus's own read-view, declared in `src/command.ts`
 * because the dependency runs store → bus. `ProjectState` satisfies it
 * structurally; that assignability is pinned on the store's side in
 * `packages/store/test/bus-snapshot.test.ts`.
 */

import type { ValidationAgentFiles, ValidationCoherence, ValidationNode, ValidationSnapshot } from '../src/index.js';

export const ROOT = 'root';
export const MANUSCRIPT = 'manuscript';
export const RESEARCH = 'research';
export const CHAPTER_ONE = 'n_7K2QX9M4A1';
export const THE_LANDING = 'n_3W8RN2TQ6C';
export const CHAPTER_TWO = 'n_5T4RW9KZB2';
export const CODEX_ENTRY = 'c_2H7KD4M9QP';
export const UNKNOWN_ID = 'n_ZZZZZZZZZZ';

export const BODY = 'Elena returns to the island.';
export const REVISION = 7;

/**
 * A validation-tree node with the snapshot fields filled in.
 *
 * Defaults to a root-level node titled by its id with no status, label, keywords,
 * synopsis or notes; any override wins. Shared by the suites that hand-build a small
 * tree (`furniture-descriptors`, `descriptors-script`, `descriptors-av-script`,
 * `coherence`) alongside `makeSnapshot`'s default tree.
 */
export function testNode(overrides: Partial<ValidationNode> & Pick<ValidationNode, 'id' | 'type'>): ValidationNode {
  return {
    parentId: null,
    title: overrides.id,
    status: null,
    label: null,
    keywords: [],
    synopsis: '',
    notes: '',
    ...overrides,
  };
}

export function makeSnapshot(overrides: {
  tree?: ValidationNode[];
  /**
   * Nodes appended to the default tree, for a row that needs a node the default lacks (a storyboard folder, a shot).
   * `tree` replaces the default tree outright; `extraNodes` adds to it, so the default is left as it is.
   */
  extraNodes?: readonly (Partial<ValidationNode> & Pick<ValidationNode, 'id' | 'parentId' | 'type'>)[];
  bodies?: Record<string, string>;
  statuses?: string[];
  labels?: string[];
  codex?: { id: string; name: string; aliases?: string[] }[];
  /** The saved export recipes (exporter.md §2), for the rows whose refusals read them. Absent means none. */
  recipes?: { name: string; includeRootIds?: string[] }[];
  /** The writer's macros (extensibility.md §10), by id and slug, for the macro rows. Absent means none. */
  macros?: { id: string; slug: string }[];
  /** The writer's hooks (hooks.md), by id, for the hook rows. Absent means none. */
  hooks?: { id: string }[];
  /** The coherence file (coherence.md §3), for the rows whose refusals read its findings, scene declarations or runs. */
  coherence?: ValidationCoherence;
  /** The project's skills (extensibility.md §10) by folder, each file as its path and the length of its bytes, for the skill rows. Absent means none. */
  skills?: Record<string, { path: string; length: number }[]>;
  /** The skills the writer turned off. Absent means every skill is on. */
  disabledSkills?: string[];
  /** The picture records and placements (pictures.md §2.1), for the `asset.*` rows whose validate reads them. Absent means none. */
  assets?: NonNullable<ValidationSnapshot['manifest']['assets']>;
  assetLinks?: NonNullable<ValidationSnapshot['manifest']['assetLinks']>;
  /** The agent's files (project-format.md §1), for the rows whose refusals read them. Absent means none. */
  agentFiles?: ValidationAgentFiles;
  /** The hall the project chose (halls.md §4.1), for `hall.clear`'s refusal of a project that has none. Absent means no hall. */
  hall?: { readonly id: string; readonly version: number; readonly starter?: string };
  /** The source shelf's records and annotations, for the `source.*` rows. Absent means no shelf. */
  sources?: NonNullable<ValidationSnapshot['sources']>;
  /** The research record, for the `research.*` rows. Absent means no record file. */
  research?: NonNullable<ValidationSnapshot['research']>;
} = {}): ValidationSnapshot {
  const tree =
    overrides.tree ??
    [
      testNode({ id: ROOT, parentId: null, type: 'root', title: 'The Lighthouse Keeper' }),
      testNode({ id: MANUSCRIPT, parentId: ROOT, type: 'folder', title: 'Manuscript' }),
      testNode({ id: RESEARCH, parentId: ROOT, type: 'folder', title: 'Research' }),
      testNode({ id: CHAPTER_ONE, parentId: MANUSCRIPT, type: 'folder', title: 'Chapter 1' }),
      testNode({
        id: THE_LANDING,
        parentId: CHAPTER_ONE,
        type: 'document',
        title: 'The Landing',
        status: 'draft',
        label: 'act-1',
        keywords: ['sea', 'grief'],
        synopsis: 'Elena returns to the island.',
        notes: 'Fix pacing in the last three paragraphs.',
      }),
      testNode({ id: CHAPTER_TWO, parentId: MANUSCRIPT, type: 'folder', title: 'Chapter 2' }),
      ...(overrides.extraNodes ?? []).map((extra) => testNode(extra)),
    ];
  const bodies =
    overrides.bodies ?? ({ [THE_LANDING]: BODY } as Record<string, string>);
  const documents = new Map(
    Object.entries(bodies).map(([id, body]) => [id, { body, revision: REVISION }]),
  );
  return {
    manifest: {
      tree,
      vocabulary: {
        statuses: (overrides.statuses ?? ['draft', 'revised', 'final']).map((id) => ({ id })),
        labels: (overrides.labels ?? ['act-1', 'act-2']).map((id) => ({ id })),
      },
      codex: overrides.codex ?? [{ id: CODEX_ENTRY, name: 'Elena' }],
      ...(overrides.recipes === undefined ? {} : { recipes: overrides.recipes }),
      ...(overrides.macros === undefined ? {} : { macros: overrides.macros }),
      ...(overrides.hooks === undefined ? {} : { agent: { hooks: overrides.hooks } }),
      ...(overrides.disabledSkills === undefined ? {} : { disabledSkills: overrides.disabledSkills }),
      ...(overrides.assets === undefined ? {} : { assets: overrides.assets }),
      ...(overrides.assetLinks === undefined ? {} : { assetLinks: overrides.assetLinks }),
      ...(overrides.hall === undefined ? {} : { hall: overrides.hall, codexTypeLabels: { subplot: 'Argument' } }),
    },
    documents,
    ...(overrides.coherence === undefined ? {} : { coherence: overrides.coherence }),
    ...(overrides.agentFiles === undefined ? {} : { agentFiles: overrides.agentFiles }),
    ...(overrides.sources === undefined ? {} : { sources: overrides.sources }),
    ...(overrides.research === undefined ? {} : { research: overrides.research }),
    ...(overrides.skills === undefined
      ? {}
      : { skills: new Map(Object.entries(overrides.skills).map(([folder, files]) => [folder, files.map((f) => ({ path: f.path, bytes: { length: f.length } }))])) }),
  };
}

/** A node carrying `keywords`, for the keyword-limit rules. */
export function nodeWithKeywords(keywords: string[]): ValidationNode {
  return testNode({
    id: THE_LANDING,
    parentId: CHAPTER_ONE,
    type: 'document',
    keywords,
  });
}
