/**
 * The input card a connected MCP server's mid-call question opens in the agent panel (extensibility.md §8.5): form mode
 * asks the writer the server's flat questions; url mode points them at a page. The server's message is untrusted text,
 * rendered as text and never as markup. Fields named or formatted like a secret never reach this card — the wire refuses
 * them before it opens — and the fixed notice says so. The card is never auto-answered: not by a permission mode, not by
 * a rule. Accept, Decline and Cancel are the writer's, always.
 */
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { useMemo, useState } from 'react';

/* lingui-set comment="The input card for a connected server's mid-call question. Interpolated values: server is the server's own name, untrusted text." */
import type { ElicitationAnswer, ElicitationAsk, ElicitationField } from '@caotang/mcp-client';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';

import { openLink } from '../app/open-external.js';
import './elicitation.css';

function valueFor(field: ElicitationField, values: Record<string, string>): string {
  return values[field.name] ?? (field.default === undefined ? '' : String(field.default));
}

function missingRequired(ask: Extract<ElicitationAsk, { mode: 'form' }>, values: Record<string, string>): boolean {
  return ask.schema.fields.some((field) => field.required && valueFor(field, values).trim() === '');
}

/** One form row: string, number, boolean (a Select of Yes/No) or enum (a Select of its choices). */
function FormRow({
  field,
  values,
  onChange,
}: {
  readonly field: ElicitationField;
  readonly values: Record<string, string>;
  readonly onChange: (name: string, value: string) => void;
}) {
  useLingui();
  const value = valueFor(field, values);
  const set = (next: string) => onChange(field.name, next);
  const title = field.title ?? field.name;
  const description = field.description;
  const id = `elicit-${field.name}`;
  const descriptionNode = description === undefined ? null : <FieldDescription>{description}</FieldDescription>;
  if (field.type === 'enum' || field.type === 'boolean') {
    const choices = field.type === 'boolean' ? ['true', 'false'] : [...(field.choices ?? [])];
    return (
      <Field>
        <FieldLabel htmlFor={id}>{title}</FieldLabel>
        <Select value={value} onValueChange={(next) => { if (typeof next === 'string') set(next); }}>
          <SelectTrigger id={id} className="elicitation-select">
            <SelectValue placeholder={t`Choose`} />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {field.type === 'boolean' ? (choice === 'true' ? t`Yes` : t`No`) : choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {descriptionNode}
      </Field>
    );
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>{title}</FieldLabel>
      <Input
        id={id}
        {...(field.type === 'number' || field.type === 'integer' ? { type: 'number' } : {})}
        value={value}
        onValueChange={set}
      />
      {descriptionNode}
    </Field>
  );
}

/** Turns the writer's typed strings into the answer's typed content, honouring each field's type. */
function typedContent(ask: Extract<ElicitationAsk, { mode: 'form' }>, values: Record<string, string>): Record<string, string | number | boolean> {
  const content: Record<string, string | number | boolean> = {};
  for (const field of ask.schema.fields) {
    const raw = valueFor(field, values);
    if (raw === '') continue;
    if (field.type === 'boolean') {
      if (raw === 'true' || raw === 'false') content[field.name] = raw === 'true';
    } else if (field.type === 'number' || field.type === 'integer') {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) content[field.name] = parsed;
    } else {
      content[field.name] = raw;
    }
  }
  return content;
}

export function ElicitationCard({
  ask,
  answer,
}: {
  readonly ask: ElicitationAsk;
  readonly answer: (answer: ElicitationAnswer) => void;
}) {
  useLingui();
  const [values, setValues] = useState<Record<string, string>>({});
  const [refused, setRefused] = useState(false);
  const change = (name: string, value: string) => setValues((current) => ({ ...current, [name]: value }));
  const fields = useMemo(() => (ask.mode === 'form' ? ask.schema.fields : []), [ask]);
  const blocked = ask.mode === 'form' && missingRequired(ask, values);
  const openUrl = async (): Promise<void> => {
    if (ask.mode !== 'url') return;
    setRefused((await openLink(ask.url)) === 'refused');
  };
  return (
    <div className="elicitation-card" data-testid="elicitation-card">
      <p className="elicitation-title">{ask.mode === 'form' ? t`${{ server: ask.serverName }} asks` : t`${{ server: ask.serverName }} points to a page`}</p>
      {/* The server's message is untrusted: it renders as plain text, never as markup. */}
      <p className="elicitation-message">{ask.message}</p>
      {ask.mode === 'form' ? (
        <>
          <div className="elicitation-fields">
            {fields.map((field) => (
              <FormRow key={field.name} field={field} values={values} onChange={change} />
            ))}
          </div>
          <p className="elicitation-notice">{t`Answers go to ${{ server: ask.serverName }}. Never type a password or key here.`}</p>
          <div className="elicitation-actions">
            <Button className="button"
              disabled={blocked}
              onClick={() => answer({ action: 'accept', content: typedContent(ask, values) })}
            >{t`Accept`}</Button>
            <Button className="button is-quiet" onClick={() => answer({ action: 'decline' })}>{t`Decline`}</Button>
            <Button className="button is-quiet" onClick={() => answer({ action: 'cancel' })}>{t`Cancel`}</Button>
          </div>
        </>
      ) : (
        <>
          <p className="elicitation-url">{ask.url}</p>
          {refused ? <p className="elicitation-notice" role="alert">{t`Caotang could not open that address.`}</p> : null}
          <p className="elicitation-notice">{t`The page opens in a new tab only when you choose it. Nothing opens on its own.`}</p>
          <div className="elicitation-actions">
            <Button className="button is-quiet" onClick={() => void openUrl()}>{t`Open the page`}</Button>
            <Button className="button" onClick={() => answer({ action: 'accept', content: {} })}>{t`Done`}</Button>
            <Button className="button is-quiet" onClick={() => answer({ action: 'decline' })}>{t`Decline`}</Button>
            <Button className="button is-quiet" onClick={() => answer({ action: 'cancel' })}>{t`Cancel`}</Button>
          </div>
        </>
      )}
    </div>
  );
}
