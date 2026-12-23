/**
 * A module Worker for `import-rtf-worker.spec.ts`: it imports the RTF reader from the dev server, exactly as an importer's own
 * `'self'` Worker will, runs it on what the page sends, and posts back what it read. It is not part of the app; the dev server serves
 * it under `/@fs/`, same origin as the page, so the page's `worker-src 'self'` admits it.
 */

import { readRtf } from '../packages/import-rtf/src/rtf.js';

import { rtfSummary, type RtfInput } from './import-rtf-summary.js';
import { answerWith } from './import-worker-scope.js';

answerWith((input: RtfInput) => rtfSummary(input, readRtf));
