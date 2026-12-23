/**
 * The comic page editor's numbered photo return (comics.md §3.4): photographs dropped, pasted or chosen on the sheet are
 * read as one imported batch, each linked to the page its file-name number names, and the proposed panel crops are handed
 * to the review before any panel claims art. The plan and its refusals are the comic engine's (planPhotoReturn).
 */

import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';

import { planPhotoReturn, type PhotoReturnPlan } from '@caotang/comic';
import type { TreeNode } from '@caotang/store';

import { explain } from '../../components/actions.js';
import type { ProjectSession } from '../../app/session.js';
import { emptyReview, pictureLabelOf, type PhotoReturnEntry, type PhotoReview } from '../ComicPhotoReturn.js';
import { IMPORT_SOURCE, type PictureImporter } from '../picture-hooks.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */
export interface UseComicPhotoReturnOptions {
  readonly session: ProjectSession;
  readonly importer: PictureImporter;
  /** The book's pages, in reading order, so a file-name number names page N. */
  readonly bookPages: readonly TreeNode[];
  readonly fail: (message: string) => void;
  readonly onReview: (review: PhotoReview) => void;
}

export function useComicPhotoReturn({ session, importer, bookPages, fail, onReview }: UseComicPhotoReturnOptions): (files: readonly File[]) => Promise<void> {
  const tree = session.state.manifest.tree;
  const planRefusalText = (plan: Extract<PhotoReturnPlan, { ok: false }>, count: number): string => {
    const parts = plan.refusals.map((refusal) => {
      if (refusal.reason === 'no-number') return t`${{ name: isolate(refusal.name) }} has no page number in its file name, like 0012.jpg`;
      if (refusal.reason === 'duplicate-page') return t`${{ name: isolate(refusal.name) }} names page ${{ number: refusal.pageNumber ?? 0 }}, and another file in this batch already names it`;
      return t`${{ name: isolate(refusal.name) }} names page ${{ number: refusal.pageNumber ?? 0 }}, which this book does not have (${{ count }} pages)`;
    });
    return `${t`Nothing was imported.`} ${parts.join(' ')}`;
  };

  /** The numbered photo return: one reviewed batch, each photograph the page's source by its file-name number. */
  const startPhotoReturn = async (files: readonly File[], assignments: readonly { readonly name: string; readonly pageNumber: number }[]): Promise<void> => {
    const result = await importer.importFiles(files, { source: IMPORT_SOURCE });
    if (result.status !== 'imported') {
      if (result.message !== undefined) fail(result.message);
      return;
    }
    const skipped = new Set(result.skipped.map((skip) => skip.name));
    const byName = new Map<string, string>();
    let index = 0;
    for (const file of files) {
      if (skipped.has(file.name)) continue;
      const assetId = result.assetIds[index];
      index += 1;
      if (assetId !== undefined) byName.set(file.name, assetId);
    }
    const entries: PhotoReturnEntry[] = [];
    for (const assignment of assignments) {
      const assetId = byName.get(assignment.name);
      const target = bookPages[assignment.pageNumber - 1];
      if (assetId === undefined || target === undefined) continue;
      const outcome = session.dispatch('asset.link', { assetId, target: { kind: 'node', nodeId: target.id }, role: 'source' });
      if (!outcome.ok) {
        fail(explain(outcome.error));
        continue;
      }
      const record = (session.state.manifest.assets ?? []).find((candidate) => candidate.id === assetId);
      entries.push({ pageId: target.id, pageNumber: assignment.pageNumber, assetId, name: assignment.name, label: pictureLabelOf(record) });
    }
    if (entries.length > 0) onReview(emptyReview(entries, tree));
  };

  return async (files: readonly File[]): Promise<void> => {
    if (files.length === 0 || bookPages.length === 0) return;
    const plan = planPhotoReturn(files.map((file) => file.name), bookPages.length);
    if (!plan.ok) {
      fail(planRefusalText(plan, bookPages.length));
      return;
    }
    await startPhotoReturn(files, plan.assignments);
  };


}