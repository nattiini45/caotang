/**
 * Small pieces every panel uses: the session hook, the status channel, a menu, a confirm dialog, an inline
 * text editor, and the debounced text field that carries the 800 ms cadence ui-modules §4.1 specifies for
 * synopsis and notes, with the presentational pieces (EmptyState, More, ModernFold). Each piece lives in
 * its own module under `shared/`; this file is the surface a panel imports them from.
 */

export { DISMISSIBLE_DISCLOSURES, useDisclosureDismissal, useSerialRequest, useSession } from './shared/hooks.js';
export { FormMessage, ReportChannel, ReportContext, useBusyAction, useReport } from './shared/report.js';
export type { BusyAction, FormFeedback } from './shared/report.js';
export type { Report, StatusMessage } from './report.js';
export { useComposingEnter, InlineText, useDebouncedText } from './shared/text.js';
export { Menu, overlayBand, placeMenu } from './shared/menu.js';
export type { MenuAnchor, MenuItem } from './shared/menu.js';
export { ChoiceDialog, ConfirmDialog } from './shared/dialogs.js';
export type { DialogChoice } from './shared/dialogs.js';
export { EmptyState, ModernFold, More } from './shared/display.js';
export { documentsLabel, formatCount, wordsLabel } from '../app/counts.js';
