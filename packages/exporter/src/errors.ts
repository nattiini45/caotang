/**
 * The refusals this package throws. Every one is thrown **before** anything is reserved, queued or written, so a caller
 * that catches one has nothing to undo.
 *
 * Each refusal is an {@link ApplyRefusal} carrying the bus's own `CommandError`: an apply that throws it is refused
 * cleanly, with the code and the corrective hint given here, and the bus writes no undo group and no activity row
 * (command-bus.md §7). Each one is still an `Error` with its message intact, so a caller outside the bus reads it as one.
 */

import { ApplyRefusal, refusal } from '@caotang/bus';

import { formatName } from './format-registry.js';
import { EXPORT_FORMATS, type ExportFormat } from './types.js';

/** A refusal of this package: the bus's `CommandError` for it, under the class's own name. */
class ExportRefusal extends ApplyRefusal {
  constructor(name: string, ...error: Parameters<typeof refusal>) {
    super(refusal(...error));
    this.name = name;
  }
}

export class UnknownExportFormatError extends ExportRefusal {
  constructor(format: string) {
    super(
      'UnknownExportFormatError',
      'invalid-params',
      `"${format}" is not an export format in this build. The formats are ${EXPORT_FORMATS.join(', ')}. Nothing was compiled or written.`,
      { target: 'format', correctiveHint: `pass one of ${EXPORT_FORMATS.join(', ')}` },
    );
  }
}

/**
 * A media compile a gate refused: a dialogue table with a row that has no line id, an Ink story that does
 * not compile, a prompt pack with a row the vendor would refuse, or a selection with nothing of the format's
 * kind in it. Thrown before anything is reserved, so nothing is written. `reasons` is one line per problem,
 * for the writer to fix; the message is the same lines joined. The format is named as the Compile dialog names it.
 */
export class MediaRefusedError extends ExportRefusal {
  readonly reasons: readonly string[];

  constructor(format: string, reasons: readonly string[]) {
    super('MediaRefusedError', 'invalid-params', `this compile as ${formatName(format)} is refused: ${reasons.join('; ')}. Nothing was compiled or written.`, {
      target: 'selection',
      correctiveHint: 'fix the problems the message names, then compile again',
    });
    this.reasons = [...reasons];
  }
}

/**
 * A CBZ or a comic EPUB asked of a host with no canvas to draw the pages on: the command line, the SDK and the MCP server (comics.md §5, D12).
 * The refusal is the spec's sentence, said before anything is reserved, so nothing is written and there is nothing to undo; it is never a
 * cover-only or empty file. The comic PDF is the format those hosts write.
 */
export class ComicRasterUnavailableError extends ExportRefusal {
  constructor() {
    super('ComicRasterUnavailableError', 'invalid-params', 'Comic EPUB and CBZ are made in the app. Open the project in Caotang and export there. Nothing was compiled or written.', {
      target: 'format',
      correctiveHint: 'open the project in Caotang and export the CBZ or comic EPUB there, or compile the comic as comic-pdf, which this host can write',
    });
  }
}

/** A binary format asked of the bus with no byte binding to hold the artifact. */
export class ExportUnavailableError extends ExportRefusal {
  constructor(format: ExportFormat) {
    super(
      'ExportUnavailableError',
      'invalid-params',
      `"${format}" is a binary artifact and this project has no byte binding to store it in (ArtifactFs holds strings only). Nothing was compiled or written. Compile it for download through the exporter instead, or bind a byte store.`,
      {
        target: 'format',
        correctiveHint: 'compile as md or txt, which are text, or attach a project folder, which gives the project a byte store',
      },
    );
  }
}

/**
 * An EPUB with no persistent identifier on record. EPUB 3.3 §5.5.2 asks that the
 * identifier survive every re-pack, so it is never derived from anything the project
 * can change: a value hashed from the project id moves when a recovery reassigns that
 * id, and a retailer would then see a new book. The compile is refused until the host
 * supplies a stored one through the metadata seam (epub-metadata.md).
 *
 * The hint names what the caller can do from where it stands. Both hosts record the
 * identifier when a project opens, so a caller that has none can compile another format
 * now, or ask the writer to open the project in Caotang, which records one (the MCP
 * server's tools cannot set it).
 */
export class NoPersistentIdentifierError extends ExportRefusal {
  constructor() {
    super(
      'NoPersistentIdentifierError',
      'invalid-params',
      'this EPUB has no persistent identifier on record, and an EPUB needs one that does not change between re-packs (epub-metadata.md; EPUB 3.3 §5.5.2). Nothing was compiled or written.',
      {
        target: 'format',
        correctiveHint:
          'compile as md, txt or docx now, or ask the writer to open the project in Caotang, which records an identifier when it opens, and then compile the EPUB again',
      },
    );
  }
}

export class UnknownRecipeError extends ExportRefusal {
  constructor(name: string, known: readonly string[]) {
    super(
      'UnknownRecipeError',
      'not-found',
      `there is no export recipe named "${name}" (known: ${known.length === 0 ? 'none' : known.map((n) => `"${n}"`).join(', ')}). Nothing was compiled or written.`,
      {
        target: name,
        correctiveHint:
          known.length === 0
            ? 'no recipe is saved yet; compile without recipeName to export the manuscript as it stands'
            : `name one of the saved recipes: ${known.map((n) => `"${n}"`).join(', ')}`,
      },
    );
  }
}

export class InvalidRecipeError extends ExportRefusal {
  constructor(reason: string) {
    super('InvalidRecipeError', 'invalid-params', `the export recipe is not valid: ${reason}. It was not saved.`, {
      target: 'recipe',
      correctiveHint: 'fix the recipe, then save it again',
    });
  }
}

/**
 * A selection naming a node the tree does not hold. The recipe path refuses a node it does not know as `not-found`
 * (descriptors-project.ts), and the selection path agrees: an id that resolves to nothing would compile a
 * title-page-only artifact that reports success, which is the outcome the bus refuses an *empty* list to prevent. The
 * refusal names every id that could not be resolved so the writer or agent can correct them all at once.
 */
export class UnknownSelectionNodeError extends ExportRefusal {
  constructor(ids: readonly string[]) {
    super(
      'UnknownSelectionNodeError',
      'not-found',
      `the selection names ${ids.length === 1 ? 'a node' : 'nodes'} the project does not hold: ${ids.map((id) => `"${id}"`).join(', ')}. Nothing was compiled or written.`,
      {
        target: 'includeRootIds',
        correctiveHint: 'name nodes that are in the project (recovery reassigns ids after an import, so read them again), or compile without a selection for the whole manuscript',
      },
    );
  }
}

/**
 * The bus compiles synchronously (command-bus.md A2), and the name reservation it
 * needs is only possible once `exports/` has been listed. Dispatching before that
 * is a caller bug, and it is refused rather than reserving a name blind. It stays a plain
 * error: it is a defect in the caller's order of calls, not a refusal of the writer's request.
 */
export class ExportNotReadyError extends Error {
  constructor() {
    super(
      'the exporter has not listed exports/ yet, so it cannot reserve an output name without risking an overwrite. Await exporter.ready() before dispatching an export. Nothing was compiled or written.',
    );
    this.name = 'ExportNotReadyError';
  }
}
