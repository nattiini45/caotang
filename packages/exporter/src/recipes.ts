/**
 * The recipes a project holds and how one compile request resolves to a format, a file stem and a plan request
 * (exporter.md §2 and §4): the manifest's `recipes[]` with the one default recipe a project before recipes holds, the
 * lookup by name, and the resolution of a request's recipe, selection and options. `exporter.ts` reads and resolves
 * through here, so a compile, a preview, a proof and a bus apply read a recipe the same way.
 */

import { DEFAULT_RECIPE_NAME } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { boilerplateFor } from './boilerplate.js';
import { ExportUnavailableError, UnknownExportFormatError, UnknownRecipeError } from './errors.js';
import { isBinaryFormat } from './format-registry.js';
import { outputTitle, requireKnownNodes, type PlanRequest } from './plan.js';
import { DEFAULT_TEMPLATE_ID, fileStem } from './template.js';
import { isExportFormat, type ExportFormat, type ExportPreviewRequest, type ExportRecipe } from './types.js';
import type { ExporterOptions } from './exporter.js';

/** The recipe a project that predates recipes holds (exporter.md §4). Its name is the bus's, which the bus checks an export against. */
const DEFAULT_RECIPE: ExportRecipe = {
  name: DEFAULT_RECIPE_NAME,
  includeRootIds: ['manuscript'],
  format: 'docx',
  templateId: DEFAULT_TEMPLATE_ID,
  options: {},
};

/**
 * The recipes a project holds (exporter.md §2): the manifest's `recipes[]`, read from the state each compile. A project
 * that predates recipes holds the one default; a project whose recipes were all deleted holds none, and says so. A
 * recipe whose format this build does not compile is left out, because it could not be run.
 */
export function recipesOf(state: ProjectState): readonly ExportRecipe[] {
  const stored = state.manifest.recipes;
  if (stored === undefined) return [DEFAULT_RECIPE];
  const recipes: ExportRecipe[] = [];
  for (const recipe of stored) {
    if (!isExportFormat(recipe.format)) continue;
    recipes.push({
      name: recipe.name,
      includeRootIds: [...recipe.includeRootIds],
      format: recipe.format,
      ...(recipe.templateId === undefined ? {} : { templateId: recipe.templateId }),
      ...(recipe.options === undefined ? {} : { options: { ...recipe.options } }),
    });
  }
  return recipes;
}

/** A recipe the state holds, by name. An unknown name is refused with the names that exist, so the caller can correct it. */
function recipeNamed(state: ProjectState, name: string): ExportRecipe {
  const all = recipesOf(state);
  const found = all.find((recipe) => recipe.name === name);
  if (found === undefined) throw new UnknownRecipeError(name, all.map((recipe) => recipe.name));
  return found;
}

/**
 * Everything a bus compile decides from its request, before it plans: the format, the recipe, the nodes, the template, the options and
 * the file stem. The compile and {@link ExporterService.preview} both resolve through this, so a recipe is read the same way by each. Each
 * refusal it raises is raised before anything is reserved or written.
 */
export function resolveRequest(
  options: Pick<ExporterOptions, 'bytes'>,
  state: ProjectState,
  request: ExportPreviewRequest,
): { readonly format: ExportFormat; readonly base: string; readonly plan: Omit<PlanRequest, 'at'> } {
  if (!isExportFormat(request.format)) throw new UnknownExportFormatError(request.format);
  const format = request.format;
  if (isBinaryFormat(format) && options.bytes === undefined) throw new ExportUnavailableError(format);

  // A recipe supplies the selection, template and options; the command's own
  // format is the output format, so one recipe can be compiled to any format.
  const recipe = request.recipeName === undefined ? undefined : recipeNamed(state, request.recipeName);
  // A part names its nodes itself, so only a whole-manuscript compile takes its selection from the recipe. A recipe on a part
  // supplies the options and the template, and the part is still the nodes the command named.
  const includeRootIds =
    request.selection.kind === 'nodes'
      ? [...request.selection.includeRootIds]
      : recipe !== undefined
        ? recipe.includeRootIds
        : ['manuscript'];
  requireKnownNodes(state, includeRootIds);
  const label = request.recipeName ?? (request.selection.kind === 'manuscript' ? 'manuscript' : 'selection');
  // A whole-manuscript compile under a named recipe is named by the recipe, except the default one: that recipe is the book itself,
  // so its file is the book's title, which is what a compile without a recipe has always been named. A part is named for what it
  // holds, so a recipe does not rename it.
  const namedByRecipe = recipe !== undefined && request.selection.kind === 'manuscript' && recipe.name !== DEFAULT_RECIPE.name;
  const untitled = boilerplateFor(state.manifest.project.language).untitled;
  const base = namedByRecipe ? fileStem(recipe.name) : fileStem(outputTitle(state, includeRootIds, state.manifest.project.name), untitled);

  return {
    format,
    base,
    plan: {
      selection: { includeRootIds: [...includeRootIds] },
      format,
      templateId: request.templateId ?? recipe?.templateId,
      options: recipe?.options ?? {},
      recipe: label,
      base,
    },
  };
}
