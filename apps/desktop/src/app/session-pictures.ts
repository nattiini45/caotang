/**
 * The session's pictures (storyboard.md §2.2, pictures.md §6): the listing of the project's stored images the exporter reads, its
 * version the views follow, the open's image check and registry backfill, and the inventory the sweep and the re-link read.
 */

import { t } from '@lingui/core/macro';
import { messageOf } from '@caotang/ids';
import { ApplyRefusal, type CommandParams, type UndoStore } from '@caotang/bus';
import {
  backfillAssetRecords,
  collectRetention,
  planRelinkPairs,
  previewSweep,
  stateRetentionRoots,
  type ProjectState,
  type RelinkPlan,
  type RetentionRoot,
  type RuntimeStore,
  type SweepPreview,
  type UndoRetentionLedger,
} from '@caotang/store';
import { assetRecordsOf } from '@caotang/exporter/export-metadata';
import { dropDanglingImages } from '@caotang/storyboard';

import { activeAppDb } from './app-db.js';
import type { AssetRecords } from './lazy-exporter.js';
import { hostRetentionRoots } from './picture-retention-host.js';
import type { ProjectAssets } from './project-assets.js';
import { browserStorage } from './unsent-copy.js';

/* lingui-set comment="Interpolated values: error is why the project's images could not be listed." */

/**
 * How long the latch that answers one moment at the front holds.
 *
 * A hidden tab coming to the front fires the window's focus and the document's visibilitychange for
 * the same moment, and the platform does not promise to post the two in the same task: a latch that
 * cleared on the next macrotask would let the second signal through, and the images would be listed
 * twice for one moment. The latch re-arms on every signal and holds for this long after the last of
 * them, so one moment costs one listing however the platform posts it.
 */
const ASSET_LISTING_LATCH_MS = 100;

/** A listing of the project's images that has finished, or the error it gave. */
type HeldImages = { readonly records: AssetRecords } | { readonly failure: unknown };

/** What the pictures read of their session. */
export interface PicturesHost {
  readonly projectId: string;
  readonly state: ProjectState;
  readonly assets: ProjectAssets;
  readonly store: RuntimeStore;
  /** The picture ids the captured compensations of the open undo groups still name (pictures.md §6.6.1). */
  readonly ledger: UndoRetentionLedger;
  undo(): UndoStore;
  /** Writes the pending journal now, so the inventory reads the words it holds. */
  keepPending(): void;
  /** The state changed outside a command: save it and re-render. */
  changed(): void;
  bump(): void;
}

/** The refusal of a compile that arrives before what it reads is ready: the images are not listed, or the exporter is still loading. */
export function exportNotReady(): ApplyRefusal {
  return new ApplyRefusal({
    code: 'io-error',
    message: t`the images of this project are still being listed, so no export was written`,
    correctiveHint: t`compile again in a moment, when the listing has finished`,
    target: 'export.compile',
  });
}

export class SessionPictures {
  /**
   * The project's stored images as the exporter names them, listed by {@link refresh}. The exporter reads them synchronously, so a
   * compile reads this, and `null` until the first listing has finished.
   */
  private held: HeldImages | null = null;
  /** How many image listings have started; a listing stores its result only when it is still the newest. */
  private listings = 0;
  /** How many times the images have been listed (`version`). */
  private listed = 0;
  /** The retention roots other parts of the app register for what they hold: an agent card's drafts and held task drafts. */
  private readonly roots = new Set<RetentionRoot>();
  /** The image check runs once, at the first settle (or attach) at which the asset list can be trusted (`ProjectAssets.listingAuthoritative`). */
  private checked = false;
  /** The images the open dropped because `assets/` does not hold them, one line each. Shown on the storyboard. */
  private dropNotes: readonly string[] = [];
  /** Whether the open's backfill of the picture registry has run (pictures.md §6.2). Once per session, after the image check. */
  private backfilled = false;
  /** The backfill in flight, so two calls that find the listing authoritative run it once. */
  private backfilling: Promise<void> | null = null;
  /** The writer's answer to the large-photo question, kept while the project is open (pictures.md §6.4 step 3). */
  largePhotos: CommandParams['asset.importBatch']['largePhotos'] = undefined;

  constructor(private readonly host: PicturesHost) {}

  /**
   * Lists the project's stored images again, for the exporter. The exporter reads them synchronously, so this runs at each point the
   * images can have changed (the open, the import of a cover or a shot's picture, the attach of a folder, an export asked for), and a
   * compile reads what it last listed. A listing that fails is held as its error: the compile that needs the images is then refused
   * with it, and no shot list is written with every image named as having no file.
   */
  async refresh(): Promise<void> {
    // Listings can overlap (the constructor's and a later import's): only the newest one started is kept, so a slow early listing
    // taken before a bundle's images loaded never replaces a newer one.
    const generation = ++this.listings;
    let held: HeldImages;
    try {
      // The binding is awaited inside the try, so a store that will not open is this listing's failure, held the way a listing
      // that cannot read is. The callers that fire this without awaiting it (the constructor, the tab's focus) then never face an
      // unhandled rejection, and a compile refuses with the reason instead of waiting on a listing that never lands.
      await this.host.assets.ready();
      held = { records: await assetRecordsOf(this.host.assets.artifactFs()) };
    } catch (failure) {
      held = { failure };
    }
    // A superseded listing neither replaces the images nor moves the version: only the listing this session kept says the images
    // have been listed again, so a slow early listing that lands late does not make every view re-list what a newer one read.
    if (generation !== this.listings) return;
    this.held = held;
    this.listed += 1;
    this.host.bump();
  }

  /**
   * The version of the project's images.
   *
   * It moves when the images have been listed again, which is when they can have changed: the open,
   * an import, a folder attached, a settle, an export asked for (`exportsReady`, which lists before
   * each compile), and the tab coming back to the front (`watch`). A view that shows the images
   * lists them again when this moves, so it does not list them on every change of the session
   * (media/hooks.ts).
   */
  version(): number {
    return this.listed;
  }

  /**
   * Lists the project's images again when the tab comes back to the front.
   *
   * A picture put into the project's folder from outside the app is one more way the images can have
   * changed: the writer drops the file into the folder with another program and comes back. The tab's
   * focus is that moment, so the listing is then, and nowhere else: a keystroke does not list the folder.
   *
   * The listeners are installed for every session, whatever its folder, so a folder attached later is
   * refreshable from the moment it exists; until then the handler returns without listing, because a
   * project without a folder has no images to pick up from outside the app. The returned function lets go.
   */
  watch(): () => void {
    const page = window;
    const visibility = document;
    // One moment at the front asks for one listing: the first signal of it is taken and the ones that follow are let through to
    // nothing, for as long as the latch holds (ASSET_LISTING_LATCH_MS).
    let listing = false;
    let latch: ReturnType<typeof setTimeout> | null = null;
    const listAgain = (): void => {
      if (!this.host.assets.hasFolder()) return;
      if (latch !== null) clearTimeout(latch);
      latch = setTimeout(() => {
        listing = false;
        latch = null;
      }, ASSET_LISTING_LATCH_MS);
      if (listing) return;
      listing = true;
      void this.refresh();
    };
    const whenVisible = (): void => {
      if (visibility.visibilityState === 'hidden') return;
      listAgain();
    };
    page.addEventListener('focus', listAgain);
    visibility.addEventListener('visibilitychange', whenVisible);
    return () => {
      page.removeEventListener('focus', listAgain);
      visibility.removeEventListener('visibilitychange', whenVisible);
      if (latch !== null) clearTimeout(latch);
    };
  }

  /**
   * The images for one compile: what the last listing read. A listing that failed, or one that has not finished, is a refusal of the
   * export (an `ApplyRefusal`, which the bus returns as a refusal, not as a defect in the apply), so no shot list is written without them.
   */
  forExport(): AssetRecords {
    if (this.held === null) throw exportNotReady();
    if ('failure' in this.held) {
      throw new ApplyRefusal({
        code: 'io-error',
        message: t`the images of this project could not be listed (${{ error: messageOf(this.held.failure) }}), so no export was written`,
        correctiveHint: t`make sure the project folder can be read, then compile again`,
        target: 'export.compile',
      });
    }
    return this.held.records;
  }

  /** Registers a root of the sweep's inventory that something outside the session holds (an agent card's drafts). Returns the way to let go of it. */
  addRetentionRoot(root: RetentionRoot): () => void {
    this.roots.add(root);
    return () => {
      this.roots.delete(root);
    };
  }

  /** Every root of §6.6.1 as one snapshot: the state's, the app's own, and the registered ones. Not authoritative when any root cannot be read. */
  retention(): ReturnType<typeof collectRetention> {
    const { host } = this;
    const roots = hostRetentionRoots(
      {
        projectId: host.projectId,
        store: host.store,
        undo: () => host.undo(),
        ledger: host.ledger,
        storage: browserStorage(),
        appDb: activeAppDb,
        keepPending: () => host.keepPending(),
      },
      () => [...this.roots],
    );
    return collectRetention([...stateRetentionRoots(host.state), ...roots]);
  }

  /** The files under `assets/` and whether the list is the whole of them: the port the picture import, the sweep and the re-link read. */
  async listing(): Promise<{ readonly authoritative: boolean; readonly files: readonly string[] }> {
    return {
      authoritative: this.host.assets.listingAuthoritative(),
      files: (await this.host.assets.listPaths()).map((path) => path.slice(path.lastIndexOf('/') + 1)),
    };
  }

  /** What `listing` and a read of one file give the re-link and the backfill. */
  private files(): { list: () => ReturnType<SessionPictures['listing']>; readBytes: (path: string) => Promise<Uint8Array | null> } {
    return { list: () => this.listing(), readBytes: (path) => this.host.assets.readBytes(path) };
  }

  /**
   * The exact files a sweep would remove now, for the writer to read before they confirm. Nothing is removed; `asset.sweep` reads the
   * listing and the roots again before it removes anything, so a file that stops being a candidate in between is left alone.
   */
  async previewSweep(): Promise<SweepPreview> {
    await this.host.assets.ready();
    return previewSweep({ listing: await this.listing(), state: this.host.state, retention: await this.retention() });
  }

  /** The records whose file is missing and an unrecorded file with the same bytes (pictures.md §6.3), or why the listing could not say. */
  async planRelink(): Promise<RelinkPlan> {
    await this.host.assets.ready();
    return planRelinkPairs(this.host.state, this.files());
  }

  /** The image references the open dropped because `assets/` does not hold their files, one line each (storyboard.md §2.2). */
  notices(): readonly string[] {
    return this.dropNotes;
  }

  /**
   * The open's image check (storyboard.md §2.2): an image reference whose file `assets/` does not hold is dropped, with one notice
   * per drop, and the save that follows writes the manifest without it. It runs once per session, at the first call that finds the
   * asset list authoritative: every open settles the session, which runs it, so the notices are on the session before any view
   * opens, and the storyboard's own call is then a no-op. A list that is not authoritative (no browser copy and no folder listed, or
   * a listing that failed) drops nothing and leaves the check to run when a later listing is (`attachFolder`).
   */
  async checkReferences(): Promise<void> {
    // After the check, a call only retries a backfill that failed (a later authoritative listing); one that ran is a no-op.
    if (this.checked) return this.backfill();
    await this.host.assets.ready();
    if (this.checked || !this.host.assets.listingAuthoritative()) return;
    this.checked = true;
    const notices = dropDanglingImages(this.host.state, this.host.assets.presentIds());
    if (notices.length > 0) {
      this.dropNotes = notices;
      this.host.changed();
    }
    await this.backfill();
  }

  /**
   * The open's backfill of the picture registry (pictures.md §6.2): every used picture whose file the listing holds gets a record in
   * `assets[]`, with its hash and size, written with the next save, the way the identifier and the language were back-filled. It runs
   * once per session, after the image check, against the same authoritative listing, so a dropped reference is never given a record.
   * A listing or read that fails costs the backfill, never the open: it is skipped, and the next call that finds the listing
   * authoritative (a settle, the storyboard opening, a folder attached) tries it again. It is marked done only when it has run.
   */
  private backfill(): Promise<void> {
    if (this.backfilled) return Promise.resolve();
    this.backfilling ??= this.runBackfill().finally(() => {
      this.backfilling = null;
    });
    return this.backfilling;
  }

  private async runBackfill(): Promise<void> {
    let added: readonly string[];
    try {
      await this.host.assets.ready();
      if (!this.host.assets.listingAuthoritative()) return;
      added = (await backfillAssetRecords(this.host.state, this.files(), new Date())).created;
    } catch {
      // Nothing is lost: a picture without a record is still shown and exported, and the records are filled in by a later try.
      return;
    }
    this.backfilled = true;
    if (added.length > 0) this.host.changed();
  }
}
