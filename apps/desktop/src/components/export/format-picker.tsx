/**
 * Owns the export dialog's format picker: the recipe select, the grouped format radio list with
 * each format's label and help, the "Open on desktop" note on a narrow window, and the vendor
 * template select a prompt pack needs. ExportDialog.tsx supplies the choices and the pick
 * handlers (picking a recipe also sets the format and vendor).
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { ExportFormat, ExportRecipe } from '@caotang/exporter';

import { PACK_TEMPLATES } from '../../media/prompt-pack-model.js';
import { OpenOnDesktop } from '../narrow.js';
import type { FormatGroup } from './format-groups.js';

export interface FormatPickerProps {
  readonly recipes: readonly ExportRecipe[];
  readonly recipeName: string | null;
  readonly onPickRecipe: (name: string) => void;
  readonly groups: readonly FormatGroup[];
  readonly format: ExportFormat;
  readonly onChooseFormat: (format: ExportFormat) => void;
  readonly narrow: boolean;
  readonly vendor: string;
  readonly onPickVendor: (vendor: string) => void;
}

export function FormatPicker({ recipes, recipeName, onPickRecipe, groups, format, onChooseFormat, narrow, vendor, onPickVendor }: FormatPickerProps): ReactNode {
  return (
    <>
    <label className="export-field">
      <span className="field-label"><Trans>Recipe</Trans></span>
      <select
        value={recipeName ?? ''}
        disabled={recipes.length === 0}
        onChange={(event) => onPickRecipe(event.target.value)}
      >
        {recipes.length === 0 ? <option value=""><Trans>No recipes saved</Trans></option> : null}
        {recipes.map((candidate) => (
          <option key={candidate.name} value={candidate.name}>
            {candidate.name}
          </option>
        ))}
      </select>
    </label>

    {groups.map((group) => (
      <fieldset key={group.name} className="export-group">
        <legend className="field-label">{group.name}</legend>
        {group.formats.map((option) => (
          <label key={option.format} className={`export-option${format === option.format ? ' is-chosen' : ''}`}>
            <input
              type="radio"
              name="export-format"
              value={option.format}
              checked={format === option.format}
              onChange={() => onChooseFormat(option.format)}
            />
            <span>
              <span className="export-option-label">{option.label}</span>
              <span className="export-option-help">{option.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
    ))}
    {narrow ? <OpenOnDesktop feature="exports" /> : null}

    {format === 'promptpack' ? (
      <label className="export-field">
        <span className="field-label"><Trans>Vendor template</Trans></span>
        <select
          value={vendor}
          onChange={(event) => onPickVendor(event.target.value)}
        >
          <option value=""><Trans>Choose a vendor template</Trans></option>
          {PACK_TEMPLATES.map((template) => (
            <option key={template.id} value={template.id}>
              {template.displayName}
            </option>
          ))}
        </select>
      </label>
    ) : null}
    </>
  );
}
