/**
 * The selected source's inspector (sources-and-evidence.md §2.7): the record fields the import guessed, edited through the
 * command bus so they stay ordinary project data and undoable.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { SourceMetaPatch } from '@caotang/bus';
import type { Source, SourceAnnotation } from '@caotang/sources';

import type { SourcePassageAttachment } from '@caotang/harness';

import type { ProjectSession } from '../app/session.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { errorText, metadataLine } from './source-shelf-format.js';

/* lingui-set comment="The Sources inspector. count is a number of annotations or pages." */

type MutableSourceMetaPatch = { -readonly [K in keyof SourceMetaPatch]: SourceMetaPatch[K] };

interface SourceDetailsForm {
  readonly title: string;
  readonly authors: string;
  readonly year: string;
  readonly bibliographyKey: string;
  readonly tags: string;
  readonly url: string;
}

function formOf(source: Source): SourceDetailsForm {
  return {
    title: source.title,
    authors: (source.authors ?? []).join(', '),
    year: source.year === undefined ? '' : String(source.year),
    bibliographyKey: source.bibliographyKey ?? '',
    tags: (source.tags ?? []).join(', '),
    url: source.origin.url ?? '',
  };
}

function listOf(text: string): readonly string[] {
  return text.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

const SourceRetextSection = lazy(() => import('./SourceRetextSection.js').then((module) => ({ default: module.SourceRetextSection })));

export function SourceInspector({ session, source, annotations, onGoToPassage, onDiscussPassage }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: readonly SourceAnnotation[]; readonly onGoToPassage: (annotation: SourceAnnotation) => void; readonly onDiscussPassage?: ((attachment: SourcePassageAttachment) => void) | undefined }): ReactNode {
  useLingui();
  const report = useReport();
  const initial = useMemo(() => formOf(source), [source]);
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState(initial);
  const yearInput = useRef<HTMLInputElement | null>(null);
  const urlInput = useRef<HTMLInputElement | null>(null);
  if (initial !== known) {
    setKnown(initial);
    setForm(initial);
  }

  const title = form.title.trim();
  const authors = listOf(form.authors);
  const tags = listOf(form.tags);
  const yearText = form.year.trim();
  const year = yearText === '' ? null : Number(yearText);
  const yearInvalid = yearText !== '' && (year === null || !Number.isSafeInteger(year) || year < 1 || year > 2200);
  const yearRule = t`Use a whole year from 1 to 2200, or leave Year empty.`;
  const bibliographyKey = form.bibliographyKey.trim();
  const url = form.url.trim();
  const urlInvalid = url !== '' && !/^https?:\/\//u.test(url);
  const urlRule = t`Use an http or https address, or leave Address empty.`;
  const titleChanged = title !== source.title;
  const patch: MutableSourceMetaPatch = {};
  if (!sameList(authors, source.authors ?? [])) patch['authors'] = authors.length === 0 ? null : authors;
  if ((source.year ?? null) !== year) patch['year'] = year;
  if ((source.bibliographyKey ?? '') !== bibliographyKey) patch['bibliographyKey'] = bibliographyKey === '' ? null : bibliographyKey;
  if (!sameList(tags, source.tags ?? [])) patch['tags'] = tags.length === 0 ? null : tags;
  if ((source.origin.url ?? '') !== url) patch['url'] = url === '' ? null : url;
  const dirty = titleChanged || Object.keys(patch).length > 0;

  useEffect(() => {
    yearInput.current?.setCustomValidity(yearInvalid ? yearRule : '');
  }, [yearInvalid, yearRule]);

  useEffect(() => {
    urlInput.current?.setCustomValidity(urlInvalid ? urlRule : '');
  }, [urlInvalid, urlRule]);

  const save = async (): Promise<void> => {
    if (!dirty || busy) return;
    setBusy(true);
    try {
      if (titleChanged) {
        const outcome = await session.renameSource({ sourceId: source.id, title });
        if (!outcome.ok) {
          report({ text: explain(outcome.error), tone: 'error' });
          return;
        }
      }
      if (Object.keys(patch).length > 0) {
        const outcome = await session.setSourceMeta({ sourceId: source.id, patch });
        if (!outcome.ok) {
          report({ text: explain(outcome.error), tone: 'error' });
          return;
        }
      }
    } catch (error) {
      report({ text: errorText(error), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const edit = (key: keyof SourceDetailsForm, value: string): void => setForm((current) => ({ ...current, [key]: value }));

  return (
    <aside className="source-inspector" aria-label={t`Source inspector`}>
      <header>
        <h3><Trans>Source details</Trans></h3>
        <p>{metadataLine(source)}</p>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Field>
          <FieldLabel><Trans>Title</Trans></FieldLabel>
          <Input value={form.title} required maxLength={300} onChange={(event) => edit('title', event.currentTarget.value)} />
        </Field>
        <Field>
          <FieldLabel><Trans>Authors</Trans></FieldLabel>
          <Input value={form.authors} onChange={(event) => edit('authors', event.currentTarget.value)} aria-describedby="source-authors-help" />
          <p id="source-authors-help" className="field-note"><Trans>Separate authors with commas.</Trans></p>
        </Field>
        <Field>
          <FieldLabel><Trans>Year</Trans></FieldLabel>
          <Input ref={yearInput} value={form.year} inputMode="numeric" onChange={(event) => edit('year', event.currentTarget.value)} />
          <FieldError />
        </Field>
        <Field>
          <FieldLabel><Trans>Bibliography key</Trans></FieldLabel>
          <Input value={form.bibliographyKey} onChange={(event) => edit('bibliographyKey', event.currentTarget.value)} />
        </Field>
        <Field>
          <FieldLabel><Trans>Address</Trans></FieldLabel>
          <Input ref={urlInput} value={form.url} inputMode="url" maxLength={2000} onChange={(event) => edit('url', event.currentTarget.value)} aria-describedby="source-url-help" />
          <p id="source-url-help" className="field-note"><Trans>The address the file came from, as you know it. Caotang keeps the file you imported; it does not open the address later.</Trans></p>
        </Field>
        <Field>
          <FieldLabel><Trans>Tags</Trans></FieldLabel>
          <Input value={form.tags} onChange={(event) => edit('tags', event.currentTarget.value)} aria-describedby="source-tags-help" />
          <p id="source-tags-help" className="field-note"><Trans>Separate tags with commas.</Trans></p>
        </Field>
        <Button type="submit" disabled={!dirty || busy} pendingAnnouncement={t`Saving source details`}><Trans>Save details</Trans></Button>
      </form>
      <dl className="source-inspector-facts">
        <dt><Trans>Origin file</Trans></dt>
        <dd>{source.origin.fileName ?? t`Not recorded`}</dd>
        <dt><Trans>Annotations</Trans></dt>
        <dd>{annotations.length}</dd>
      </dl>
      {source.kind !== 'pdf' ? null : (
        <Suspense fallback={null}>
          <SourceRetextSection session={session} source={source} annotations={annotations} />
        </Suspense>
      )}
      <section className="source-inspector-annotations">
        <h3><Trans>Annotations</Trans></h3>
        {annotations.length === 0 ? <p><Trans>No annotations yet.</Trans></p> : (
          <ol aria-label={t`Source annotations`}>
            {annotations.map((annotation) => (
              <li key={annotation.id}>
                <blockquote>{annotation.anchor.exact}</blockquote>
                <div className="source-annotation-meta">
                  {'page' in annotation.anchor.address ? <span>{t`Page ${{ number: annotation.anchor.address.page + 1 }}`}</span> : null}
                  {'block' in annotation.anchor.address ? <span>{t`Block ${{ number: annotation.anchor.address.block.replace(/^b_/u, '') }}`}</span> : null}
                  <Button onClick={() => onGoToPassage(annotation)}><Trans>Go to passage</Trans></Button>
                  {onDiscussPassage === undefined ? null : (
                    <Button onClick={() => {
                      const address = annotation.anchor.address;
                      if ('page' in address) onDiscussPassage({ kind: 'source-passage', sourceId: source.id, address: { page: address.page + 1 }, quote: annotation.anchor.exact });
                      if ('block' in address) onDiscussPassage({ kind: 'source-passage', sourceId: source.id, address: { block: address.block }, quote: annotation.anchor.exact });
                    }}><Trans>Discuss this passage</Trans></Button>
                  )}
                </div>
                {annotation.note === undefined ? null : <p>{annotation.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </aside>
  );
}
