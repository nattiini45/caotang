/** The source shelf's record shapes — sources-and-evidence.md §2.1, §2.8 and §5.5. */

export type SourceKind = 'pdf' | 'html' | 'epub' | 'rtf' | 'text' | 'docx' | 'odt' | 'reference';

export interface SourceOrigin {
  readonly url?: string;
  readonly fileName?: string;
  readonly importedAt: string;
  readonly via: 'file' | 'drop' | 'import' | 'manual';
  readonly [key: string]: unknown;
}

export interface SourceTextInfo {
  readonly extractor: string;
  readonly sha256: string;
  readonly pages?: number;
  readonly blocks?: number;
  readonly extractedAt: string;
  /** The artifact the current projection lives in, when a re-extraction moved it off `<id>.text.json` (§5.4). */
  readonly artifact?: string;
  readonly [key: string]: unknown;
}

export interface Source {
  readonly id: string;
  readonly kind: SourceKind;
  title: string;
  authors?: string[];
  year?: number;
  origin: SourceOrigin;
  file?: string;
  sha256?: string;
  bytes?: number;
  text?: SourceTextInfo;
  limitation?: string;
  bibliographyKey?: string;
  tags?: string[];
  addedAt: string;
  updatedAt: string;
  readonly [key: string]: unknown;
}

export type SourceAddress = { readonly page: number } | { readonly block: string };

export interface SourceRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SourceAnchor {
  readonly address: SourceAddress;
  readonly from: number;
  readonly to: number;
  exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly rects?: readonly SourceRect[];
  readonly sourceSha: string;
  readonly textSha: string;
  readonly [key: string]: unknown;
}

export interface SourceAnnotation {
  readonly id: string;
  readonly sourceId: string;
  kind: 'highlight' | 'citation';
  anchor: SourceAnchor;
  note?: string;
  tags?: string[];
  origin: 'writer' | 'agent';
  createdAt: string;
  updatedAt: string;
  readonly [key: string]: unknown;
}

/** The opaque source and annotation id shapes, shared by the file reader and the artifact path writer. */
export const SOURCE_ID_PATTERN = /^s_[0-9A-HJKMNP-TV-Z]{10}$/;
export const ANNOTATION_ID_PATTERN = /^h_[0-9A-HJKMNP-TV-Z]{10}$/;

export const SOURCE_LIMITS = {
  originalBytes: 32 * 1024 * 1024,
  pdfPages: 2_000,
  projectionBytes: 16 * 1024 * 1024,
  sourcesPerProject: 200,
  annotationsPerProject: 8_000,
  recordsPerProject: 2_000,
  quoteChars: 4_000,
  noteChars: 4_000,
  pinnedSourcesPerTurn: 3,
  attachmentsPerTurn: 3,
  readChars: 8_000,
  searchHits: 8,
  importBatchFiles: 20,
} as const;
