/**
 * The shapes a read Plottr `.pltr` file takes (#290): its books, beats, plot lines, cards, codex entities, notes,
 * tags, categories, embedded images and the keys it did not recognise. Shared by the reader and the entity and image
 * modules beside it; no DOM and no dependency.
 */

export interface PlottrBook { readonly id: string; readonly title: string }
export interface PlottrBeat { readonly id: string; readonly bookId: string; readonly title: string; readonly position: number; readonly parentId?: string }
export interface PlottrLine { readonly id: string; readonly bookId: string; readonly title: string; readonly position: number; readonly series: boolean }
export interface PlottrCard {
  readonly id: string;
  readonly bookId?: string;
  readonly beatId?: string;
  readonly lineId?: string;
  readonly seriesLineId?: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  readonly positionWithinLine: number;
  readonly positionInChapter: number;
  readonly tags: readonly string[];
  readonly characters: readonly string[];
  readonly places: readonly string[];
  readonly imageId?: string;
  readonly pov?: string;
}
export interface PlottrAttribute {
  readonly key: string;
  readonly value: string;
}

export interface PlottrEntity {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly notes: string;
  readonly tags: readonly string[];
  readonly categoryId?: string;
  readonly imageId?: string;
  readonly attributes: readonly PlottrAttribute[];
}
export interface PlottrNote {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly tags: readonly string[];
  readonly characters: readonly string[];
  readonly places: readonly string[];
  readonly imageId?: string;
}
export interface PlottrImage {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly mislabeled: boolean;
}
export interface PlottrRead {
  readonly title?: string;
  readonly books: readonly PlottrBook[];
  readonly beats: readonly PlottrBeat[];
  readonly lines: readonly PlottrLine[];
  readonly cards: readonly PlottrCard[];
  readonly characters: readonly PlottrEntity[];
  readonly places: readonly PlottrEntity[];
  readonly notes: readonly PlottrNote[];
  readonly tags: ReadonlyMap<string, string>;
  readonly categories: ReadonlyMap<string, string>;
  readonly images: readonly PlottrImage[];
  readonly unknownKeys: readonly string[];
  readonly imageBytesDropped: number;
}
export type PlottrResult = { readonly ok: true; readonly value: PlottrRead } | { readonly ok: false; readonly error: { readonly kind: 'too-large' | 'too-many-items' | 'not-json' | 'not-plottr'; readonly message: string } };
