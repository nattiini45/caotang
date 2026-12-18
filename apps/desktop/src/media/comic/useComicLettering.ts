/**
 * The vendored lettering faces the comic page editor draws balloons with (comics.md §3.3): Comic Neue for speech and
 * Bangers for sound effects. The faces are fetched and registered best effort when the editor opens; a face that cannot
 * load falls back to the CSS stack, so the page still renders.
 */

import { useEffect, useRef } from 'react';

import { BANGERS_FAMILY, COMIC_NEUE_FAMILY } from '@caotang/comic';

/** Registers the vendored lettering faces for the editor, best effort: when a face cannot load, the CSS fallback stack renders the balloons anyway. */
export function useComicLetteringFaces(): void {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const add = async (family: string, load: () => Promise<{ default: string }>): Promise<void> => {
      try {
        const { default: url } = await load();
        const response = await fetch(url);
        if (!response.ok) return;
        const face = new FontFace(family, await response.arrayBuffer());
        await face.load();
        document.fonts.add(face);
      } catch {
        // A face that did not load falls back to the CSS stack, so the page still renders.
      }
    };
    void Promise.all([
      add(COMIC_NEUE_FAMILY, () => import('@caotang/font-comic-lettering/ComicNeue-Regular.woff?url')),
      add(BANGERS_FAMILY, () => import('@caotang/font-comic-lettering/Bangers-Regular.woff?url')),
    ]);
  }, []);
}

