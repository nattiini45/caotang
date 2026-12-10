/**
 * A module Worker for `import-read-worker.spec.ts`: it imports the shared import readers from the dev server, exactly as an
 * importer's own `'self'` Worker will, runs them on what the page sends, and posts back what they read. It is not part of the
 * app; the dev server serves it under `/@fs/`, same origin as the page, so the page's `worker-src 'self'` admits it.
 */

import { attr, descendants, readXml, textOf } from '../packages/import-read/src/xml.js';
import { openZip } from '../packages/import-read/src/zip.js';

import { readersSummary, type ReadersInput } from './import-read-summary.js';
import { answerWith } from './import-worker-scope.js';

answerWith((input: ReadersInput) => readersSummary(input, { readXml, descendants, attr, textOf, openZip }));
