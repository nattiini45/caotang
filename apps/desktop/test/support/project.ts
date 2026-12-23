/** The project the app's tests build by hand: an empty manifest made into a project state, with any documents a case needs. */
import { addDocument, createEmptyManifest, createProjectState, type AddDocumentOptions, type ProjectState } from '@caotang/store';

/** A document to add; it goes under the manuscript and takes the fixture's `now` unless it says otherwise. */
export type FixtureDocument = Omit<AddDocumentOptions, 'parentId'> & { readonly parentId?: string };

export interface ProjectFixtureOptions {
  /** The project's name. Default `Fixture`. */
  readonly name?: string;
  /** When the manifest, and each document, was created. Default: the clock. */
  readonly now?: Date;
  /** When the derived word counts are stamped (`createProjectState`'s `now`). Default: the clock. */
  readonly derivedAt?: Date;
  /** The locale the project's language default is read from. */
  readonly locale?: string;
  /** Pins the project identifier's random part. */
  readonly uuid?: () => string;
  readonly docs?: readonly FixtureDocument[];
}

export function projectFixture(options: ProjectFixtureOptions = {}): ProjectState {
  const manifest = createEmptyManifest(options.name ?? 'Fixture', options.now, {
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    ...(options.uuid === undefined ? {} : { uuid: options.uuid }),
  });
  const state = createProjectState(manifest, options.derivedAt === undefined ? {} : { now: options.derivedAt });
  for (const doc of options.docs ?? []) {
    addDocument(state, { parentId: 'manuscript', ...(options.now === undefined ? {} : { now: options.now }), ...doc });
  }
  return state;
}
