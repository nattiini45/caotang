/**
 * The hall chooser, and the one call that commits the writer's choice (halls.md §5.3). It is one lazy chunk with its own catalogue: Home's
 * form draws it on the first screen it shows, and the create that uses its choice is the same gesture, so the apply travels with it.
 *
 * Everything the chooser needs is a static import of this module, which keeps it one chunk: the catalogue, the body and the apply are
 * fetched together or not at all. The catalogue settles before the chips draw, so they never show English and then the writer's language.
 */
import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';

import type { ProjectSession } from '../app/session.js';
import { LazyBoundary, lazyView } from '../components/lazy-view.js';
import { applyHall } from './apply-hall.js';
import { HallChooser as ChooserBody, type HallChooserProps } from './HallChooser.js';
import { chooserCatalogueReady } from './chooser-catalogue.js';
import type { HallChoice } from './chooser-model.js';

export type { HallChooserProps } from './HallChooser.js';
export type { HallChoice } from './chooser-model.js';

const Chooser = lazyView(async () => {
  await chooserCatalogueReady;
  return { default: ChooserBody };
});

/** Applies the hall the writer picked, once the project exists; the chunk is already here because the chooser was. */
export async function applyChosenHall(session: ProjectSession, choice: HallChoice): Promise<readonly string[]> {
  return await applyHall(session, choice);
}

export function HallChooser(props: HallChooserProps): ReactNode {
  return (
    <LazyBoundary label={t`What are you writing?`} variant="notice">
      <Chooser {...props} />
    </LazyBoundary>
  );
}
