/**
 * The shapes a read Scapple board takes (#295): its version, notes with their appearance and embedded image, shapes,
 * the note styles a note's appearance is matched against, the losses that name what was left out, and the named
 * refusals. Shared by the reader and the note, appearance and image modules beside it.
 */

export interface ScappleImage {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
  readonly supported: boolean;
}

export interface ScappleAppearance {
  readonly fill?: string;
  readonly border?: string;
  readonly textColor?: string;
  readonly alignment?: string;
  readonly borderStyle?: string;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
}

export interface ScappleNote {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly image?: ScappleImage;
  readonly connected: readonly number[];
  readonly pointsTo: readonly number[];
  readonly appearance: ScappleAppearance;
  readonly styles: readonly string[];
}

export interface ScappleShape {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill?: string;
  readonly border?: string;
}

export interface ScappleStyle {
  readonly id: string;
  readonly name: string;
  readonly textColor?: string;
  readonly fillColor?: string;
  readonly borderColor?: string;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly affectsTextColor: boolean;
  readonly affectsBody: boolean;
  readonly affectsFont: boolean;
}

export interface ScappleLoss {
  readonly code: 'field';
  readonly subject: 'dangling-connection' | 'duplicate-id' | 'unsupported-image' | 'invalid-image' | 'formatting' | 'appearance' | 'inferred-style' | 'xml-warning' | 'invalid-note' | 'board-settings' | 'truncated-text' | 'truncated-connections' | 'invalid-connection';
  readonly title?: string;
  readonly value?: string;
  readonly count?: number;
  readonly detail?: string;
  readonly message: string;
}

export interface ScappleBoard {
  readonly version: string;
  readonly notes: readonly ScappleNote[];
  readonly shapes: readonly ScappleShape[];
  readonly styles: readonly ScappleStyle[];
  readonly losses: readonly ScappleLoss[];
}

export type ScappleError =
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'not-scapple' }
  | { readonly kind: 'unsupported-version'; readonly version: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'empty' };

export type ScappleResult = { readonly ok: true; readonly value: ScappleBoard } | { readonly ok: false; readonly error: ScappleError };
