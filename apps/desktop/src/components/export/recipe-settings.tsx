/**
 * Owns the export dialog's "Settings for this recipe" fold: the fieldset of every per-format
 * recipe option (title page, contents, pictures, notes, citations, paper, font, scene numbers,
 * comic and timeline controls) and the "Save these settings as a new recipe" row. ExportDialog.tsx
 * passes the shown options, the chosen format and the save handlers; each change calls
 * onSaveOptions with the whole shown state.
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { EXPORT_TEMPLATES, type ExportFormat } from '@caotang/exporter';
import { CITATION_STYLE_IDS, RECIPE_SCRIPT_FONTS, SCENE_NUMBER_OPTIONS, type RecipeScriptFont, type SceneNumbersOption } from '@caotang/bus';

import { withPictureMode, type PictureControlsShown, type PictureMode } from '../../app/export-picture-options.js';
import { ModernFold } from '../shared.js';
import { AuthorField, CharLimitField, ColourEmojiControl, ContentsLabelField, MatterTextField, SiteUrlField, TeleprompterWidthField, TitlePageLineField } from './fields.js';
import { CITATION_STYLE_LABELS, NOTES_LABELS, PICTURE_MODE_LABELS, SCENE_NUMBER_LABELS, SCRIPT_FONT_LABELS, TEMPLATE_LABELS, type ShownOptions } from './recipe-options.js';

export interface RecipeSettingsProps {
  readonly format: ExportFormat;
  /** The recipe's layout template id (exporter.md §2, Export templates); `default` when the recipe names none. */
  readonly templateId: string;
  readonly onSaveTemplate: (templateId: string) => void;
  readonly shown: ShownOptions;
  /** The chosen recipe's name; each draft field is keyed by it so it starts again from that recipe's value. */
  readonly recipeName: string | undefined;
  /** True while no recipe is chosen, when every control in the fieldset is disabled. */
  readonly disabled: boolean;
  readonly pictureControls: PictureControlsShown | undefined;
  readonly newName: string;
  readonly onChangeNewName: (name: string) => void;
  readonly onSaveOptions: (next: ShownOptions) => void;
  readonly onInvalid: (text: string) => void;
  readonly onSaveAsNew: () => void;
}

export function RecipeSettings({ format, templateId, onSaveTemplate, shown, recipeName, disabled, pictureControls, newName, onChangeNewName, onSaveOptions, onInvalid, onSaveAsNew }: RecipeSettingsProps): ReactNode {
  // The templates style the prose book formats (exporter.md §2, Export templates). A media format has its own rendering and keeps
  // its templateId for the prompt pack's vendor, which the format picker offers instead.
  const templatesOffered = format === 'md' || format === 'txt' || format === 'docx' || format === 'epub' || format === 'prose-pdf';
  return (
    <ModernFold label={t`Settings for this recipe`} className="export-recipe">
      <fieldset className="export-group" disabled={disabled}>
        <legend className="field-label"><Trans>Settings for this recipe</Trans></legend>
        <label className="export-option">
          <input
            type="checkbox"
            checked={shown.titlePage}
            onChange={(event) => onSaveOptions({ ...shown, titlePage: event.target.checked })}
          />
          <span className="export-option-label"><Trans>Title page</Trans></span>
        </label>
        <label className="export-option">
          <input type="checkbox" checked={shown.toc} onChange={(event) => onSaveOptions({ ...shown, toc: event.target.checked })} />
          <span className="export-option-label"><Trans>Contents list</Trans></span>
        </label>
        {/* Each field is keyed by the recipe, so it starts again from that recipe's value when the recipe changes. The two are
            siblings, so each key also names its field: one key for both is React's duplicate-key warning. */}
        {templatesOffered ? (
          <label className="export-field">
            <span className="export-option-label"><Trans>Template</Trans></span>
            <select value={templateId} onChange={(event) => onSaveTemplate(event.target.value)}>
              {EXPORT_TEMPLATES.map((template) => (
                <option key={template.id} value={template.id}>
                  {TEMPLATE_LABELS[template.id] ?? template.id}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <AuthorField
          key={`author:${recipeName ?? ''}`}
          value={shown.author}
          onSave={(author) => onSaveOptions({ ...shown, author })}
        />
        {templatesOffered && templateId === 'academic' ? (
          <>
            <TitlePageLineField
              key={`institution:${recipeName ?? ''}`}
              label={t`Institution`}
              value={shown.institution}
              onSave={(institution) => onSaveOptions({ ...shown, institution })}
            />
            <TitlePageLineField
              key={`course:${recipeName ?? ''}`}
              label={t`Course`}
              value={shown.course}
              onSave={(course) => onSaveOptions({ ...shown, course })}
            />
            <TitlePageLineField
              key={`supervisor:${recipeName ?? ''}`}
              label={t`Supervisor`}
              value={shown.supervisor}
              onSave={(supervisor) => onSaveOptions({ ...shown, supervisor })}
            />
            <TitlePageLineField
              key={`subjectSemester:${recipeName ?? ''}`}
              label={t`Subject semester`}
              value={shown.subjectSemester}
              onSave={(subjectSemester) => onSaveOptions({ ...shown, subjectSemester })}
            />
            <TitlePageLineField
              key={`module:${recipeName ?? ''}`}
              label={t`Module`}
              value={shown.module}
              onSave={(module) => onSaveOptions({ ...shown, module })}
            />
            <TitlePageLineField
              key={`semester:${recipeName ?? ''}`}
              label={t`Semester`}
              value={shown.semester}
              onSave={(semester) => onSaveOptions({ ...shown, semester })}
            />
            <TitlePageLineField
              key={`matriculationNumber:${recipeName ?? ''}`}
              label={t`Matriculation number`}
              value={shown.matriculationNumber}
              onSave={(matriculationNumber) => onSaveOptions({ ...shown, matriculationNumber })}
            />
          </>
        ) : null}
        {templatesOffered ? (
          <>
            <MatterTextField
              key={`abstract:${recipeName ?? ''}`}
              label={t`Abstract`}
              value={shown.abstract}
              onSave={(abstract) => onSaveOptions({ ...shown, abstract })}
            />
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.listOfFigures}
                onChange={(event) => onSaveOptions({ ...shown, listOfFigures: event.target.checked })}
              />
              <span className="export-option-label"><Trans>List of figures</Trans></span>
            </label>
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.listOfTables}
                onChange={(event) => onSaveOptions({ ...shown, listOfTables: event.target.checked })}
              />
              <span className="export-option-label"><Trans>List of tables</Trans></span>
            </label>
            <MatterTextField
              key={`abbreviations:${recipeName ?? ''}`}
              label={t`Abbreviations`}
              value={shown.abbreviations}
              onSave={(abbreviations) => onSaveOptions({ ...shown, abbreviations })}
            />
            <MatterTextField
              key={`appendix:${recipeName ?? ''}`}
              label={t`Appendix`}
              value={shown.appendix}
              onSave={(appendix) => onSaveOptions({ ...shown, appendix })}
            />
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.declarationPage}
                onChange={(event) => onSaveOptions({ ...shown, declarationPage: event.target.checked })}
              />
              <span className="export-option-label"><Trans>Declaration page at the end</Trans></span>
            </label>
            {shown.declarationPage ? (
              <>
                <TitlePageLineField
                  key={`declarationHeading:${recipeName ?? ''}`}
                  label={t`Declaration heading`}
                  value={shown.declarationHeading}
                  onSave={(declarationHeading) => onSaveOptions({ ...shown, declarationHeading })}
                />
                <MatterTextField
                  key={`declaration:${recipeName ?? ''}`}
                  label={t`Declaration wording`}
                  value={shown.declaration}
                  onSave={(declaration) => onSaveOptions({ ...shown, declaration })}
                />
                <p className="export-option-help">
                  <Trans>Your own wording goes on the page above a signature line. Leave it empty and the page prints the heading and the signature line only.</Trans>
                </p>
              </>
            ) : null}
            {format === 'docx' ? (
              <label className="export-field">
                <span className="export-option-label"><Trans>Page numbers</Trans></span>
                <select
                  value={shown.pageNumbering ?? ''}
                  onChange={(event) =>
                    onSaveOptions({ ...shown, pageNumbering: event.target.value === 'roman-arabic' ? 'roman-arabic' : undefined })
                  }
                >
                  <option value=""><Trans>Arabic, numbered from 1</Trans></option>
                  <option value="roman-arabic"><Trans>Roman in the front matter, then Arabic from 1</Trans></option>
                </select>
              </label>
            ) : null}
          </>
        ) : null}
        {shown.toc && (format === 'md' || format === 'docx' || format === 'epub') ? (
          <ContentsLabelField
            key={`contents:${recipeName ?? ''}`}
            value={shown.contentsLabel}
            onSave={(contentsLabel) => onSaveOptions({ ...shown, contentsLabel })}
          />
        ) : null}
        {pictureControls === undefined ? null : (
          <>
            {pictureControls.mode === undefined ? null : (
              <label className="export-field">
                <span className="export-option-label"><Trans>Pictures in the text</Trans></span>
                <select
                  value={pictureControls.mode}
                  onChange={(event) =>
                    onSaveOptions({ ...shown, pictures: withPictureMode(shown.pictures, format, event.target.value as PictureMode) })
                  }
                >
                  {pictureControls.modes.map((mode) => (
                    <option key={mode} value={mode}>
                      {PICTURE_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {pictureControls.linkNote ? (
              <p className="export-option-help">
                <Trans>The links point into the project folder, so they break if the exported file is moved away from it.</Trans>
              </p>
            ) : null}
            {pictureControls.keepMetadata ? (
              <label className="export-option">
                <input
                  type="checkbox"
                  checked={shown.pictures.keepPictureMetadata}
                  onChange={(event) => onSaveOptions({ ...shown, pictures: { ...shown.pictures, keepPictureMetadata: event.target.checked } })}
                />
                <span className="export-option-label"><Trans>Keep the pictures’ private details, such as where they were taken</Trans></span>
              </label>
            ) : null}
            {pictureControls.keepWebp ? (
              <label className="export-option">
                <input
                  type="checkbox"
                  checked={shown.pictures.epubKeepWebp}
                  onChange={(event) => onSaveOptions({ ...shown, pictures: { ...shown.pictures, epubKeepWebp: event.target.checked } })}
                />
                <span className="export-option-label"><Trans>Keep WebP pictures as they are (for Apple Books; other readers may show them blank)</Trans></span>
              </label>
            ) : null}
          </>
        )}
        {format === 'docx' || format === 'epub' || format === 'txt' || format === 'prose-pdf' ? (
          <label className="export-field">
            <span className="export-option-label"><Trans>Footnotes</Trans></span>
            <select
              value={shown.notes}
              onChange={(event) => onSaveOptions({ ...shown, notes: event.target.value === 'endnote' ? 'endnote' : 'footnote' })}
            >
              {(['footnote', 'endnote'] as const).map((option) => (
                <option key={option} value={option}>
                  {NOTES_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {format === 'md' || format === 'docx' || format === 'epub' || format === 'txt' || format === 'prose-pdf' ? (
          <label className="export-field">
            <span className="export-option-label">{t`Citations`}</span>
            <select
              value={shown.citationStyle ?? ''}
              onChange={(event) => {
                const picked = event.target.value;
                const style = CITATION_STYLE_IDS.find((id) => id === picked);
                onSaveOptions({ ...shown, citationStyle: style });
              }}
            >
              <option value="">{t`Leave [@key] as written`}</option>
              {CITATION_STYLE_IDS.map((id) => (
                <option key={id} value={id}>
                  {CITATION_STYLE_LABELS[id]}
                </option>
              ))}
            </select>
            <p className="export-option-help">
              <Trans>Each [@key] becomes a citation in this style, and the works it cites are listed at the end. A key that names no source is named in the compile log.</Trans>
            </p>
          </label>
        ) : null}
        {format === 'dialogue-csv' || format === 'dialogue-xlsx' ? (
          <CharLimitField
            key={`limit:${recipeName ?? ''}`}
            value={shown.charLimit}
            onSave={(charLimit) => onSaveOptions({ ...shown, charLimit })}
            onInvalid={onInvalid}
          />
        ) : null}
        {format === 'teleprompter' ? (
          <TeleprompterWidthField
            key={`telewidth:${recipeName ?? ''}`}
            value={shown.teleprompterWidth}
            onSave={(teleprompterWidth) => onSaveOptions({ ...shown, teleprompterWidth })}
            onInvalid={onInvalid}
          />
        ) : null}
        {format === 'rss' || format === 'atom' ? (
          <>
            <SiteUrlField
              key={`siteurl:${recipeName ?? ''}`}
              value={shown.siteUrl}
              onSave={(siteUrl) => onSaveOptions({ ...shown, siteUrl })}
              onInvalid={onInvalid}
            />
            <p className="export-option-help">
              <Trans>The feed&apos;s address — where the site serves it. A compile refuses without it.</Trans>
            </p>
          </>
        ) : null}
        {format === 'pdf' || format === 'fdx' ? (
          <label className="export-field">
            <span className="export-option-label"><Trans>Paper size</Trans></span>
            {/* Letter is the screenplay's own paper, so choosing it leaves the option out of the recipe. */}
            <select
              value={shown.pageSize ?? 'Letter'}
              onChange={(event) => onSaveOptions({ ...shown, pageSize: event.target.value === 'A4' ? 'A4' : undefined })}
            >
              <option value="Letter"><Trans>US Letter</Trans></option>
              <option value="A4"><Trans>A4</Trans></option>
            </select>
          </label>
        ) : null}
        {format === 'pdf' ? (
          <>
            <label className="export-field">
              <span className="export-option-label"><Trans>Scene numbers</Trans></span>
              <select
                value={shown.sceneNumbers}
                onChange={(event) => onSaveOptions({ ...shown, sceneNumbers: event.target.value as SceneNumbersOption })}
              >
                {SCENE_NUMBER_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {SCENE_NUMBER_LABELS[option]}
                  </option>
                ))}
              </select>
            </label>
            <label className="export-field">
              <span className="export-option-label"><Trans>Font</Trans></span>
              <select
                value={shown.scriptFont ?? 'courier-prime'}
                onChange={(event) => onSaveOptions({ ...shown, scriptFont: event.target.value as RecipeScriptFont })}
              >
                {RECIPE_SCRIPT_FONTS.map((option) => (
                  <option key={option} value={option}>
                    {SCRIPT_FONT_LABELS[option]}
                  </option>
                ))}
              </select>
            </label>
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.continued}
                onChange={(event) => onSaveOptions({ ...shown, continued: event.target.checked })}
              />
              <span className="export-option-label"><Trans>(MORE) and (CONT’D) where a speech crosses a page</Trans></span>
            </label>
            <ColourEmojiControl format="pdf" shown={shown} onChange={(colourEmoji) => onSaveOptions({ ...shown, colourEmoji })} />
          </>
        ) : null}
        {format === 'prose-pdf' ? (
          <>
            <label className="export-field">
              <span className="export-option-label"><Trans>Paper size</Trans></span>
              {/* Letter is the prose PDF's own paper, so choosing it leaves the option out of the recipe. */}
              <select
                value={shown.pageSize ?? 'Letter'}
                onChange={(event) => onSaveOptions({ ...shown, pageSize: event.target.value === 'A4' ? 'A4' : undefined })}
              >
                <option value="Letter"><Trans>US Letter</Trans></option>
                <option value="A4"><Trans>A4</Trans></option>
              </select>
            </label>
            <label className="export-field">
              <span className="export-option-label"><Trans>Font</Trans></span>
              <select
                value={shown.scriptFont ?? 'courier-prime'}
                onChange={(event) => onSaveOptions({ ...shown, scriptFont: event.target.value as RecipeScriptFont })}
              >
                {RECIPE_SCRIPT_FONTS.map((option) => (
                  <option key={option} value={option}>
                    {SCRIPT_FONT_LABELS[option]}
                  </option>
                ))}
              </select>
            </label>
            <ColourEmojiControl format="prose-pdf" shown={shown} onChange={(colourEmoji) => onSaveOptions({ ...shown, colourEmoji })} />
            <label className="export-field">
              <span className="export-option-label"><Trans>Profile</Trans></span>
              <select
                value={shown.pdfProfile ?? 'plain'}
                onChange={(event) => onSaveOptions({ ...shown, pdfProfile: event.target.value === 'pdfa-2u' ? 'pdfa-2u' : undefined })}
              >
                <option value="plain"><Trans>A plain PDF</Trans></option>
                <option value="pdfa-2u"><Trans>PDF/A-2u, for filing and archives</Trans></option>
              </select>
            </label>
          </>
        ) : null}
        {format === 'comic-pdf' ? (
          <>
            <label className="export-option">
              <input type="checkbox" checked={shown.bleed} onChange={(event) => onSaveOptions({ ...shown, bleed: event.target.checked })} />
              <span className="export-option-label"><Trans>Bleed: extend the art past the trim, for a printer</Trans></span>
            </label>
            <label className="export-option">
              <input type="checkbox" checked={shown.cropMarks} onChange={(event) => onSaveOptions({ ...shown, cropMarks: event.target.checked })} />
              <span className="export-option-label"><Trans>Crop marks: print the trim lines in the margin</Trans></span>
            </label>
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.paperFrames}
                onChange={(event) => onSaveOptions({ ...shown, paperFrames: event.target.checked })}
              />
              <span className="export-option-label"><Trans>Paper frames: blank numbered frames to draw in, without the pictures</Trans></span>
            </label>
            <p className="export-option-help"><Trans>The reading direction is the book’s own setting, so a recipe does not change it.</Trans></p>
          </>
        ) : null}
        {format === 'contact-sheet-pdf' || format === 'timeline-pdf' ? (
          <>
            <label className="export-field">
              <span className="export-option-label"><Trans>Paper size</Trans></span>
              <select
                value={shown.pageSize ?? 'A4'}
                onChange={(event) => onSaveOptions({ ...shown, pageSize: event.target.value === 'Letter' ? 'Letter' : 'A4' })}
              >
                <option value="A4"><Trans>A4</Trans></option>
                <option value="Letter"><Trans>US Letter</Trans></option>
              </select>
            </label>
            {format === 'contact-sheet-pdf' ? (
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.paperFrames}
                onChange={(event) => onSaveOptions({ ...shown, paperFrames: event.target.checked })}
              />
              <span className="export-option-label"><Trans>Paper frames: blank numbered frames to draw in, without the pictures</Trans></span>
            </label>
            ) : null}
            {format === 'timeline-pdf' ? (
              <label className="export-option">
                <input
                  type="checkbox"
                  checked={shown.timelinePictures}
                  onChange={(event) => onSaveOptions({ ...shown, timelinePictures: event.target.checked })}
                />
                <span className="export-option-label"><Trans>Pictures: show each scene’s pictures as small thumbnails on its bar</Trans></span>
              </label>
            ) : null}
            {format === 'contact-sheet-pdf' ? (
              <ColourEmojiControl format="contact-sheet-pdf" shown={shown} onChange={(colourEmoji) => onSaveOptions({ ...shown, colourEmoji })} />
            ) : null}
          </>
        ) : null}
      </fieldset>

      <div className="export-field export-save-new">
        <label className="export-field">
          <span className="export-option-label"><Trans>Save these settings as a new recipe</Trans></span>
          <input
            type="text"
            value={newName}
            maxLength={80}
            placeholder={t`For example, Beta read`}
            onChange={(event) => onChangeNewName(event.target.value)}
          />
        </label>
        <button type="button" className="button" onClick={onSaveAsNew} disabled={newName.trim() === ''}>
          <Trans>Save as recipe</Trans>
        </button>
      </div>
    </ModernFold>
  );
}
