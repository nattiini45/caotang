/**
 * The end of a provider setup (ProviderSetup.tsx): the profile's name and the models now ready to pick from, with Done to close
 * the panel and Add another provider to start again.
 */
import { isolate } from '@caotang/i18n';
import { Trans } from '@lingui/react/macro';
import type { RefObject, ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';

/* lingui-set comment="Interpolated values: model, name, provider, total" */

export function DoneStep({
  done,
  heading,
  onClose,
  onReset,
}: {
  done: { readonly name: string; readonly models: readonly string[]; readonly note?: string };
  heading: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onReset: () => void;
}): ReactNode {
  const doneName = isolate(done.name);
  const doneModels = done.models;
  const doneModel = doneModels[0] ?? '';
  const doneModelList = doneModels.join(', ');
  const doneCount = doneModels.length;
  return (
    <section className="provider-setup profile-form is-wide" aria-labelledby="provider-setup-title">
      <h4 id="provider-setup-title" ref={heading} tabIndex={-1}>
        <Trans>{doneName} is ready</Trans>
      </h4>
      <p role="status">
        {doneModels.length === 1 ? (
          <Trans>The agent now uses <bdi>{doneModel}</bdi>.</Trans>
        ) : (
          <Trans>Every one of these {doneCount} models is ready to pick from in the chat window: <bdi>{doneModelList}</bdi>.</Trans>
        )}
      </p>
      {done.note === undefined ? null : <p className="field-help">{done.note}</p>}
      <div className="profile-form-actions">
        <Button className="button is-primary" onClick={onClose}><Trans>Done</Trans></Button>
        <Button className="button is-quiet" onClick={onReset}><Trans>Add another provider</Trans></Button>
      </div>
    </section>
  );
}
