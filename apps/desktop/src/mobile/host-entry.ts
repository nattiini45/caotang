/**
 * The mobile build's first module (docs/architecture/mobile.md §3.1). The build puts this script before the studio's own
 * entry, so the host's bridge is installed before `main.tsx` reads `window.caotangDesktop`.
 */
import { installMobileHost } from './host.js';

installMobileHost();
