/**
 * "Save image" for the timeline ([timeline.md §8](docs/architecture/timeline.md)): a browser-only PNG of the drawn canvas; the
 * file is never written to the project. The state is the save's progress and its refusal, which the view shows beside the controls.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { useState } from 'react';
import { t } from '@lingui/core/macro';

import { saveTimelineImage } from '../../app/timeline-image.js';
import type { ProjectSession } from '../../app/session.js';

/** Idle, in flight, or the message of a refused save. */
export type ImageSave = 'idle' | 'saving' | { readonly error: string };

export interface TimelineImageSave {
  readonly imageSave: ImageSave;
  readonly saveImage: () => void;
}

/** Saves the timeline under the current scope; a second click while saving does nothing. */
export function useTimelineImage(session: ProjectSession, scopeId: string | null, announce: (text: string) => void): TimelineImageSave {
  const [imageSave, setImageSave] = useState<ImageSave>('idle');
  const saveImage = (): void => {
    if (imageSave === 'saving') return;
    setImageSave('saving');
    void saveTimelineImage({ state: session.state, scopeId }).then((outcome) => {
      setImageSave(outcome.ok ? 'idle' : { error: outcome.message });
      if (!outcome.ok) return;
      const name = outcome.filename;
      announce(t`Saved the timeline image as “${{ name }}”.`);
    });
  };
  return { imageSave, saveImage };
}
