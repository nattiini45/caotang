/**
 * The outbox between `pictures.view` and the agent loop: the view port's host delivers the images for a turn
 * here, the loop takes them after the turn's tool results are pushed and sends them in one user message
 * (`pictureViewMessage`), because the gateway refuses an image part on any role but `user`.
 */

import type { ChatMessage, ImagePart } from '@caotang/gateway';

/**
 * Where a host collects the images `pictures.view` produced until the loop sends them. The loop takes a turn's images after it has
 * pushed that turn's tool results and sends them in one user message (`pictureViewMessage`): the gateway refuses an image on any other role.
 */
export interface PictureOutbox {
  readonly deliver: (turnId: string, images: readonly ImagePart[]) => void;
  /** Takes and clears what was delivered for a turn, in delivery order. */
  readonly take: (turnId: string) => readonly ImagePart[];
}

export function createPictureOutbox(): PictureOutbox {
  const held = new Map<string, ImagePart[]>();
  return {
    deliver: (turnId, images) => {
      held.set(turnId, [...(held.get(turnId) ?? []), ...images]);
    },
    take: (turnId) => {
      const taken = held.get(turnId) ?? [];
      held.delete(turnId);
      return taken;
    },
  };
}

/** The user message that carries the images a view produced. The text names each so the model can tell them apart. */
export function pictureViewMessage(images: readonly ImagePart[]): ChatMessage {
  const names = images.map((image, index) => `${index + 1}. ${image.caption ?? 'no caption'}`).join('\n');
  return { role: 'user', content: [{ type: 'text', text: `The pictures pictures.view returned, in the order asked:\n${names}` }, ...images] };
}
