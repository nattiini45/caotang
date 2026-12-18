/**
 * The publish section of the inspector (../InspectorSections.tsx): the publish fields a document carries
 * (web-publishing.md §2), one debounced input each. A refusal keeps what was typed and reports the bus's sentence; an empty
 * field clears it; the tags input takes a comma list. A document with no publish date is a draft.
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';
import type { TreeNode } from '@caotang/store';
import { setPublish, succeeded } from '../actions.js';
import type { ProjectSession } from '../../app/session.js';
import { useDebouncedText, useReport, useSession } from '../shared.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

/**
 * The publish fields a document carries (web-publishing.md §2), one debounced input each — the same commit shape as
 * the synopsis field: a refusal keeps what was typed and reports the bus's sentence. Empty clears the field; the tags
 * input takes a comma list. A document with no publish date is a draft, so the date field's note says what clearing it
 * does.
 */
export function PublishSection({ session, node }: { session: ProjectSession; node: TreeNode }): ReactNode {
  useSession(session);
  useLingui();
  const publish = node.publish ?? {};
  return (
    <section className="inspector-section" aria-label={t`Publishing`} data-testid="publish-section">
      <h3 className="field-label">
        <Trans>Publishing</Trans>
      </h3>
      {publishFields().map(({ field, label, placeholder }) => (
        <PublishField
          key={field}
          session={session}
          node={node}
          field={field}
          label={label}
          placeholder={placeholder}
          stored={field === 'tags' ? publishTagsOf(publish).join(', ') : typeof publish[field] === 'string' ? (publish[field] as string) : ''}
          {...(field === 'tags' ? { commit: tagsOf } : {})}
        />
      ))}
      <p className="field-note">
        <Trans>A document with no publish date is a draft: it compiles into a preview but stays out of a feed.</Trans>
      </p>
    </section>
  );
}

type PublishFieldName = 'slug' | 'publishedAt' | 'tags' | 'canonical' | 'description' | 'layout';

/** The publish fields in the order the section shows them, read when it renders so the words follow the interface language. */
function publishFields(): readonly { readonly field: PublishFieldName; readonly label: string; readonly placeholder: string }[] {
  return [
    { field: 'slug', label: t`Slug`, placeholder: t`The address segment` },
    { field: 'publishedAt', label: t`Publish date`, placeholder: t`2026-11-15T12:00:00Z` },
    { field: 'tags', label: t`Tags`, placeholder: t`A comma-separated list` },
    { field: 'canonical', label: t`Canonical address`, placeholder: t`https://example.com/post` },
    { field: 'description', label: t`Description`, placeholder: t`The summary a feed item shows` },
    { field: 'layout', label: t`Layout`, placeholder: t`A template name, passed through` },
  ];
}

/** The tags input takes a comma list; an empty one clears the field. */
function tagsOf(text: string): string[] | null {
  const tags = text
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');
  return tags.length > 0 ? tags : null;
}

/** The tags a publish record carries, as the input shows them — any non-string entries are left for the store to carry. */
function publishTagsOf(publish: Record<string, unknown>): string[] {
  const tags = publish['tags'];
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [];
}

function PublishField({
  session,
  node,
  field,
  label,
  placeholder,
  stored,
  commit,
}: {
  session: ProjectSession;
  node: TreeNode;
  field: PublishFieldName;
  label: string;
  placeholder: string;
  stored: string;
  commit?: (text: string) => string | string[] | null;
}): ReactNode {
  const report = useReport();
  const draft = useDebouncedText(stored, (text) => {
    const value = commit !== undefined ? commit(text) : text.trim() === '' ? null : text;
    return succeeded(setPublish(session, node.id, field, value), report);
  });
  return (
    <label className="scene-field">
      <span className="field-label">{label}</span>
      <input
        type="text"
        aria-label={label}
        placeholder={placeholder}
        value={draft.value}
        onChange={(event) => draft.change(event.target.value)}
        onBlur={draft.flush}
      />
    </label>
  );
}
