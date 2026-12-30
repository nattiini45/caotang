/**
 * The stage (modern-interface.md §5.3, §6): the shell-only container M4 (#305) builds, the wallpaper and everything floating on it.
 * The **page** beside it, one floating sheet of paper centred in the room the sidebar and the companion leave, is the shared tree's
 * centre (shell/tree.tsx) since #698, so this file keeps only what draws a stage of its own (the projects screen's desktop).
 *
 * Geometry is custom properties on the stage (shell-modern.css has the defaults). {@link StageGeometry} sets them through the CSSOM
 * (React's `style` prop), which `style-src 'self'` does not govern (§11); #306's `modernLayout` computes it.
 */

import type { ReactNode } from 'react';

import { geometryProperties, type StageGeometry } from './geometry.js';

export { geometryProperties, type StageGeometry } from './geometry.js';

export function Stage({
  geometry,
  sidebar,
  compactOrnaments,
  children,
}: {
  geometry?: StageGeometry;
  /** Whether a sidebar takes room at the inline-start edge (until a geometry says how much). */
  sidebar: boolean;
  compactOrnaments?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div className={`modern-stage${sidebar ? ' has-sidebar' : ''}`} data-testid="modern-stage" data-compact-ornaments={compactOrnaments ? '' : undefined} style={geometryProperties(geometry)}>
      {/* Decorative: drawn once by the stylesheet, fixed, never animated, and hidden from assistive technology (§5.3). */}
      <div className="modern-wallpaper" aria-hidden="true" data-testid="modern-wallpaper" />
      {children}
    </div>
  );
}

