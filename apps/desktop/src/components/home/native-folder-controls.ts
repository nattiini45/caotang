/**
 * Owns the one lazy wrapper around NativeFolderControls, shared by the Home project list (copy to a
 * folder) and Home's recent-folders section, so both use a single lazily loaded component.
 */

import { lazy } from 'react';

export const NativeFolderControls = lazy(() => import('../NativeFolderControls.js'));
