/**
 * `pictures.view` (pictures.md §8.1): the async port that sends up to four pictures to a vision model, or
 * their stored descriptions as text when the model does not accept images. The host says whether the route
 * has vision, reads the stored bytes, resizes when it can, and delivers the images for the loop to send.
 */

// i18n: model-facing

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import { imageLimitsFor, type ImagePart, type RouteImageLimits } from '@caotang/gateway';
import {
  ASSETS_DIR,
  assetFileName,
  isAssetId,
  readPictureHeader,
  sha256Hex,
  sniffPicture,
  type PictureMime,
  type ReadAssetRecord,
} from '@caotang/pictures';

import { invalidParams, limitExceeded, notFound } from '../../errors.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { AsyncToolPort, CallParams, PortContext } from '../../types.js';
import { listIn } from '../params-read.js';
import { readAnswer } from '../result.js';
import { VIEW_MAX_EDGE, VIEW_MAX_PICTURES } from './metadata.js';
import { NO_HIDDEN, pictureView, withheldPictures } from './read-rules.js';
import { pictureRecordOf, unknownPicture } from './targets.js';
import { lead } from './text.js';

export const picturesViewParams: ObjectSpec = param.object(
  'The pictures to look at.',
  {
    assetIds: param.list(
      `One to ${VIEW_MAX_PICTURES} picture ids (a_…).`,
      param.string('One picture id.', { nonBlank: true, maxLength: 64 }),
      { minItems: 1, maxItems: VIEW_MAX_PICTURES, unique: true },
    ),
    maxPx: param.integer(`The longest side to send, in pixels, at most ${VIEW_MAX_EDGE}. Default ${VIEW_MAX_EDGE}. Smaller is cheaper and shows less detail.`, { minimum: 64, maximum: VIEW_MAX_EDGE }),
  },
  ['assetIds'],
);

export interface ViewedPicture {
  readonly bytes: Uint8Array;
  readonly mime: PictureMime;
  readonly width: number;
  readonly height: number;
}

/**
 * What `pictures.view` needs from the host. The harness has no decoder, no file access and no idea which model the turn runs on, so
 * each is the host's to say. Without a host the tool is not wired and is refused as such.
 */
export interface PictureViewHost {
  /** Whether the active model for this turn accepts image parts (the route's `caps.vision`). */
  readonly vision: () => boolean;
  /** One stored picture's bytes, by its project path (`assets/a_….png`), or `undefined` when the file is not there. */
  readonly readBytes: (path: string) => Promise<Uint8Array | undefined>;
  /**
   * Shrinks a picture so its long edge is at most `longEdge` (the resize-on-decode path). A host that cannot decode leaves it out,
   * and the tool then follows the non-resizing rule: stored bytes within the limits, or a refusal.
   */
  readonly resize?: (picture: ViewedPicture, longEdge: number) => Promise<ViewedPicture>;
  /** The transport's image limits for the active route. Default: the gateway's route-agnostic row. */
  readonly limits?: () => RouteImageLimits;
  /**
   * Hands the turn's loop the images to send. An image part is valid only on a `user` message (the gateway's rule), so the tool result
   * cannot carry one: the loop sends them in a user message after the tool results (`pictureViewMessage`).
   */
  readonly deliver: (turnId: string, images: readonly ImagePart[]) => void;
}

const kib = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`;

function viewSummary(picture: ReadAssetRecord): Readonly<Record<string, unknown>> {
  return {
    id: picture.id,
    ...(picture.caption === undefined ? {} : { caption: picture.caption }),
    ...(picture.alt === undefined ? {} : { alt: picture.alt }),
    ...(picture.decorative === true ? { decorative: true } : {}),
    ...(picture.transcription?.text === undefined ? {} : { transcription: lead(picture.transcription.text, 1500) }),
  };
}

function tooBig(message: string, hint: string): Result<never, CommandError> {
  return err(limitExceeded(message, hint, 'assetIds'));
}

const CANNOT_SHRINK_REMEDY =
  'this host cannot shrink a picture: open the project in the Caotang app and store a working copy of it, or import a copy within the limit, then view it again';

export function viewPort(host: PictureViewHost): AsyncToolPort {
  return async (params: CallParams, context: PortContext) => {
    const ids = listIn(params['assetIds']).filter((id): id is string => typeof id === 'string');
    const maxPx = typeof params['maxPx'] === 'number' ? Math.min(params['maxPx'], VIEW_MAX_EDGE) : VIEW_MAX_EDGE;
    // A picture a read rule withholds (only placed in withheld parts) is answered as one that does not exist, as a withheld node is.
    const held = withheldPictures(context.state, pictureView(context.state, context.withheld ?? NO_HIDDEN));
    const pictures: ReadAssetRecord[] = [];
    for (const [index, id] of ids.entries()) {
      const found = isAssetId(id) && !held.has(id) ? pictureRecordOf(context.state, id) : undefined;
      if (found === undefined) return err(unknownPicture(id, `assetIds[${index}]`));
      pictures.push(found);
    }
    const summaries = pictures.map(viewSummary);

    if (!host.vision()) {
      const undescribed = pictures.filter((picture) => picture.caption === undefined && picture.alt === undefined && picture.transcription?.text === undefined);
      const notes = [
        'The active model does not accept images, so you are reading each picture’s stored description and not the picture itself. Do not describe what it looks like beyond what is written here.',
        ...(undescribed.length === 0 ? [] : [`${undescribed.map((picture) => picture.id).join(', ')} ${undescribed.length === 1 ? 'has' : 'have'} no caption, alt text or transcription, so there is nothing to read for ${undescribed.length === 1 ? 'it' : 'them'}`]),
      ];
      return ok(
        readAnswer(
          { pictures: summaries, images: 'none: text only' },
          `read the descriptions of ${pictures.length} ${pictures.length === 1 ? 'picture' : 'pictures'}, as text`,
          notes,
        ),
      );
    }

    const limits = host.limits?.() ?? imageLimitsFor(undefined);
    const parts: ImagePart[] = [];
    const sent: Readonly<Record<string, unknown>>[] = [];
    let total = 0;
    for (const [index, picture] of pictures.entries()) {
      const where = `assetIds[${index}]`;
      const file = assetFileName(picture.id, picture.mime as PictureMime);
      if (picture.file !== file) {
        return err(invalidParams(`the record of ${picture.id} names the file "${picture.file}", not ${file}, so it was not read`, 'the registry entry is damaged: ask the writer to check the picture in the Pictures board', where));
      }
      const stored = await host.readBytes(`${ASSETS_DIR}/${file}`);
      if (stored === undefined) {
        return err(notFound(`the file of ${picture.id} is missing from the project’s assets`, 'ask the writer to relink the picture, or read its description with pictures.list', where));
      }
      const sniffed = sniffPicture(stored);
      if (!sniffed.ok || sniffed.mime !== picture.mime) {
        return err(invalidParams(`the bytes of ${picture.id} are not the ${picture.mime} its record says, so it was not sent`, 'the file is damaged or was replaced: ask the writer to import it again', where));
      }
      const header = readPictureHeader(stored, sniffed.mime);
      if (!header.ok) {
        return tooBig(`the size of ${picture.id} could not be read from its file, so it could not be checked against the ${maxPx} px long edge and was not sent`, CANNOT_SHRINK_REMEDY);
      }

      let shown: ViewedPicture = { bytes: stored, mime: sniffed.mime, width: header.displayWidth, height: header.displayHeight };
      let how = 'as stored';
      const edge = Math.max(header.displayWidth, header.displayHeight);
      if (edge > maxPx) {
        if (host.resize === undefined) {
          return tooBig(
            `${picture.id} is ${header.displayWidth} × ${header.displayHeight} px, and its long edge of ${edge} px is over the ${maxPx} px that can be sent, so it was not sent. This host cannot shrink a picture.`,
            CANNOT_SHRINK_REMEDY,
          );
        }
        const resized = await host.resize(shown, maxPx);
        if (Math.max(resized.width, resized.height) > maxPx) {
          return tooBig(`${picture.id} came back from the host at ${resized.width} × ${resized.height} px, over the ${maxPx} px that can be sent, so it was not sent`, 'ask for a smaller maxPx, or tell the writer the host could not shrink the picture');
        }
        shown = resized;
        how = `downscaled from ${header.displayWidth} × ${header.displayHeight} to ${resized.width} × ${resized.height} px`;
      }
      if (shown.bytes.length > limits.maxImageBytes) {
        return tooBig(
          `${picture.id} is ${kib(shown.bytes.length)} (${shown.bytes.length} bytes) ${how === 'as stored' ? 'as stored' : 'after shrinking'}, over the ${kib(limits.maxImageBytes)} (${limits.maxImageBytes} bytes) one picture may be sent, so it was not sent`,
          how === 'as stored' && host.resize === undefined ? CANNOT_SHRINK_REMEDY : 'ask for a smaller maxPx, or tell the writer to import a smaller copy',
        );
      }
      total += shown.bytes.length;
      if (total > limits.maxTotalBytes) {
        return tooBig(`these pictures are ${kib(total)} together, over the ${kib(limits.maxTotalBytes)} one message may carry, so none was sent`, 'view them one or two at a time');
      }
      const label = picture.caption ?? picture.alt;
      parts.push({
        type: 'image',
        mime: shown.mime,
        bytes: shown.bytes,
        hash: await sha256Hex(shown.bytes),
        size: shown.bytes.length,
        ...(label === undefined ? {} : { caption: label }),
      });
      sent.push({ id: picture.id, width: shown.width, height: shown.height, bytes: shown.bytes.length, sent: how });
    }

    host.deliver(context.turnId, parts);
    return ok(
      readAnswer(
        { pictures: summaries, images: sent },
        `${parts.length === 1 ? 'one picture' : `${parts.length} pictures`} attached to the next message, ${sent.every((entry) => entry['sent'] === 'as stored') ? 'as stored' : 'some shrunk'}`,
        ['The pictures follow this result in the next message, in the order asked.'],
      ),
    );
  };
}
