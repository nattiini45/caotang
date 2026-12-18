/**
 * The agent's picture tools (pictures.md §8.1): list, view, annotate, attach, import, place and transcribe.
 *
 * The list reads the registry; annotate and attach map onto `asset.setMeta`, `asset.setLinkMeta`, `asset.link` and
 * `asset.unlink`; import maps onto `asset.import`, which awaits the host's file write and so runs from an async port;
 * place composes the never-exposed `editor.insert` primitive under the grant the writer's confirmation gives it
 * (`PreparedCommand.inherit`). Transcribe is the model-backed async port of `tools/transcription.ts`: the loop stages
 * its plan, generates only after approval, and the reviewed pages publish through the single `asset.transcribe` command.
 *
 * **The module is self-contained until the registry takes it.** `PICTURE_TOOL_NAMES`, `PICTURE_TOOL_METADATA` and
 * `PICTURE_DEFINITIONS` are what `metadata.ts` and `table.ts` join; `ACCEPT_EDITS_TOOLS` takes `pictures.annotate` and
 * `pictures.attach` and not the other four (pictures.md §8.1).
 *
 * **Where each tool lives.** The tools are split under `pictures/`: `metadata.ts` holds the names, limits and
 * registry rows; `targets.ts`, `text.ts` and `read-rules.ts` are what the tools share; `list.ts`, `annotate.ts`,
 * `attach.ts`, `place.ts`, `import-port.ts` and `view.ts` each own one tool, `outbox.ts` carries viewed images to
 * the loop, and `definitions.ts` joins the tools and ports for the registry. This file is the module's face: every
 * name the rest of the harness imports is re-exported here, so importers keep naming `tools/pictures.js`.
 */

// i18n: model-facing

export {
  PICTURE_TOOL_NAMES,
  PICTURE_TOOL_METADATA,
  VIEW_MAX_PICTURES,
  VIEW_MAX_EDGE,
  PICTURE_BATCH_MAX,
  type PictureToolName,
  type PictureToolMetadata,
} from './pictures/metadata.js';
export { picturesListParams, prepareList } from './pictures/list.js';
export { picturesAnnotateParams, prepareAnnotate } from './pictures/annotate.js';
export { picturesAttachParams, refineAttach, prepareAttach } from './pictures/attach.js';
export { picturesPlaceParams, preparePlace } from './pictures/place.js';
export { picturesImportParams, importPort } from './pictures/import-port.js';
export { picturesViewParams, viewPort, type ViewedPicture, type PictureViewHost } from './pictures/view.js';
export { createPictureOutbox, pictureViewMessage, type PictureOutbox } from './pictures/outbox.js';
export { picturePorts, PICTURE_DEFINITIONS, PICTURE_ACCEPT_EDITS_TOOLS } from './pictures/definitions.js';
