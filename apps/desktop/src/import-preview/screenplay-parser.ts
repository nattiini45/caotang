/**
 * The two screenplay readers the preview Worker imports on first use. A narrow re-export keeps the bundle split exact:
 * a dynamic import of the screenplay package's root would be a namespace import and would carry the renderers into the first load.
 */
export { importFdx, importFountainScript } from '@caotang/screenplay';
