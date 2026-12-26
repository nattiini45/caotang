/** The Office readers' failure kinds the shelf presents in the interface language (sources-and-evidence.md §2.5). */
export type OfficeImportErrorKind = 'not-docx' | 'empty-docx' | 'not-odt' | 'empty-odt';

/** One Office reader failure carried from the session's staging step to the shelf's presentation layer. */
export class OfficeImportError extends Error {
  override readonly name = 'OfficeImportError';
  constructor(readonly kind: OfficeImportErrorKind, message: string = kind) {
    super(message);
  }
}
