/**
 * What the registry joins for the picture tools (pictures.md §8.1): the async ports (`picturePorts`), the
 * definitions `table.ts` keys by tool name (`PICTURE_DEFINITIONS`), and the write-auto tools that accept
 * edits (`PICTURE_ACCEPT_EDITS_TOOLS`). `table.ts` joins them; nothing here may import `table.ts`.
 */

import type { CommandError } from '@caotang/bus';

import type { ObjectSpec } from '../../schema.js';
import type { AsyncToolPort, CallParams, PortToolName, PrepareFn } from '../../types.js';
import { transcriptionParams } from '../transcription.js';
import { prepareAnnotate, picturesAnnotateParams } from './annotate.js';
import { prepareAttach, picturesAttachParams, refineAttach } from './attach.js';
import { importPort, picturesImportParams } from './import-port.js';
import { prepareList, picturesListParams } from './list.js';
import type { PictureToolName } from './metadata.js';
import { preparePlace, picturesPlaceParams } from './place.js';
import { picturesViewParams, viewPort, type PictureViewHost } from './view.js';

/** The async ports of the picture tools. `pictures.import` needs only the bus; `pictures.view` is wired when a host says how to read and show a picture. */
export function picturePorts(host?: PictureViewHost): Readonly<Partial<Record<PortToolName, AsyncToolPort>>> {
  return {
    'pictures.import': importPort,
    ...(host === undefined ? {} : { 'pictures.view': viewPort(host) }),
  };
}

export type PictureDefinition =
  | { readonly kind: 'native'; readonly params: ObjectSpec; readonly prepare: PrepareFn; readonly refine?: (params: CallParams) => CommandError | undefined }
  | { readonly kind: 'port'; readonly port: PortToolName; readonly params: ObjectSpec };

/** The registry definitions, in `table.ts`'s `Definition` shape, keyed by tool name. */
export const PICTURE_DEFINITIONS: Readonly<Record<PictureToolName, PictureDefinition>> = {
  'pictures.list': { kind: 'native', params: picturesListParams, prepare: prepareList },
  'pictures.view': { kind: 'port', port: 'pictures.view', params: picturesViewParams },
  'pictures.annotate': { kind: 'native', params: picturesAnnotateParams, prepare: prepareAnnotate },
  'pictures.attach': { kind: 'native', params: picturesAttachParams, prepare: prepareAttach, refine: refineAttach },
  'pictures.import': { kind: 'port', port: 'pictures.import', params: picturesImportParams },
  'pictures.place': { kind: 'native', params: picturesPlaceParams, prepare: preparePlace },
  'pictures.transcribe': { kind: 'port', port: 'pictures.transcribe', params: transcriptionParams },
};

/** The write-auto tools `ACCEPT_EDITS_TOOLS` takes (pictures.md §8.1). The other four are not in it. */
export const PICTURE_ACCEPT_EDITS_TOOLS: readonly PictureToolName[] = ['pictures.annotate', 'pictures.attach'];
