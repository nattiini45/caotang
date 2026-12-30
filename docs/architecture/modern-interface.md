# Modern interface — a spatial shell beside Classic

> Status: **built.** Epic #301, milestone "Modern interface". Every phase of §16 is built: the foundation and the Interface setting (M1, #302, #314), the shell actions and regions (M2, #303), Classic's token layer and the skin hook (M3, #304, #331), the stage, page and materials (M4, #305), the ornaments, ⋯ and the morph (M5, #306), the tab bar and sidebar (M6, #307), Scene info (M7, #308), the agent window (M8, #309), the palette (M9, #310), dialogs, menus, notices and Home (M10, #311), the narrow layout (M11, #312), and the accessibility and reachability gate with focus mode (M12, #313). The parity gate (D4) is open: new writers start in Modern, existing writers stay on Classic, and Settings no longer says "Preview". Not built: the review capsule beside a marked change (§8.7) and any Classic skin (§2.2: the hook only). The decisions in §17 bind later work.
> Scope: a second **shell** for the writing studio, called **Modern**, chosen by the owner from the concept "Glass 2 · Spatial" (2026-10-31): the manuscript as one solid floating page on a wallpaper, glass ornaments on its edges, a binder that grows out of a slim tab bar, the inspector and the status line in a scene-info popover, views that switch by morphing the page, and the agent in a companion glass window. The current interface stays, unchanged, as **Classic**, and the writer chooses in Settings › Appearance › Interface. A token layer that lets later **skins** restyle Classic (concepts A Calm, B Glass, C Focus) is designed here as a hook only.
> Cross-refs: the Classic shell, the narrow layout and Settings = [ui-modules.md](ui-modules.md) §0–§5 · the keyboard map = `apps/desktop/src/app/keymap.ts` and ui-modules §2.5/§5.6 · the agent panel = [agent-harness.md](agent-harness.md) §8 · the editor, ghost and review marks = [editor-engine.md](editor-engine.md) §8/§15 · the codex panel = [codex-panels.md](codex-panels.md) · findings = [coherence.md](coherence.md) §8 · the binder footer = [binder-filters.md](binder-filters.md), [goals-progress.md](goals-progress.md) · interface languages and right-to-left = [i18n.md](i18n.md) §3, §5, §7 · the bundle gate = `tools/check-bundle-size.mjs` · the concept = `ui-concepts/glass2-spatial/index.html` (a design reference outside the repository; this document is the contract, not the mock).

## 0. What exists today

| Area | Where | What Modern builds on, or must not break |
|---|---|---|
| The shell | `components/Workspace.tsx` (1,553 lines before M2; since M2 the state, the handlers and the dialogs, with the layout in `components/shell/ClassicShell.tsx`): a toolbar, a left rail with five tabs (Binder, Codex, Activity, Trace, Findings), the centre (Editor / Corkboard radio group, the storage banner, the editor or a media view, the agent drawer), the inspector, the status line, and every dialog | All state and handlers live in one component; the JSX is the Classic layout. Modern needs the state, not the layout. |
| The narrow layout | `app/narrow-model.ts`, `components/narrow.tsx`, `@media (max-width: 959px)` in `styles.css` | `NARROW_QUERY`, `NarrowPanel`, `togglePanel`, `DESKTOP_FEATURE_KEYS` ("Open on desktop"), the drawer and sheet focus rules (ui-modules §1). |
| Duplicated actions | Before M2, the wide toolbar's buttons and the narrow **More** menu (`overflowItems`) listed the same eleven actions twice, with the same handlers. Since M2 both render from `app/shell-actions.ts` | Modern's **⋯** menu and the palette would be a third and fourth copy. §4.2 makes one list. |
| Colour tokens | 23 colour tokens on `:root` in `styles.css`, redefined twice for dark (the system query, and `:root[data-theme='dark']`) | They are the Classic values and stay exact. |
| Everything else in CSS | Before M3: `--radius: 8px` was the only shape token; `styles.css` had 53 literal `border-radius` values and 14 `rgba()` literals, `features.css` 11 radii, `media/media.css` 14, and the per-component sheets a few more; paddings, control heights and transitions were literals. Since M3 (#304) 652 declarations read the tokens of §5.1; a literal that fits no step (a 10 or 14 px space, a 3, 5 or 10 px radius, a rem or em size, a heading size) stays a literal | Modern changes size, shape, density and motion, so those literals become tokens whose Classic values equal the literals they replace (§5.4). |
| Theme | `app/theme.ts`: `caotang.theme` in local storage, applied as `data-theme` on `<html>` before the first paint, only for an explicit choice | The interface preference follows the same pattern for the same reason (§3). |
| Settings › Appearance | `AppearanceSection` in `components/settings/appearance-section.tsx`: the theme radio only | Gains **Interface** (and, for Modern, **Reduce transparency** and **Reduce motion**). |
| CSP | `index.html`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:` | No inline `<style>`, no `style` attribute in markup, no eval, no WebAssembly (§11). |
| Bundle gate | `tools/check-bundle-size.mjs` on `main`: `index` capped at 1,565,000 B raw, first load 886,000 B gzip, all JS 6,265,000 B raw; no CSS gate | Modern must not touch Classic's first load (§12). |
| Tests | Playwright e2e in Chromium (Firefox and WebKit on pull requests), `e2e/a11y-surfaces.spec.ts` (axe), `e2e/unit/theme-contrast.spec.ts` (token ratios), `e2e/mobile-shell.spec.ts` (narrow, emulated); no screenshot assertions ("no pixel assertions in v0.1", ui-modules §6) | Visual snapshots arrive with M1 (§15). Every existing spec assumes Classic and is pinned to it (§3.4). |

The owner's verdict on the current interface, and on the earlier glass concept: too much at once, too dense, not see-through. "Reframe, don't reskin": start from what a writer does moment to moment, show the writing and a handful of controls, and let everything else appear on demand.

## 1. Goals and non-goals

**Goals**

- G1. A default writing screen with the page and **at most ten** visible controls, every one at least **44 by 44 px**.
- G2. **Nothing becomes unreachable.** Every surface, control and keyboard path in Classic has a home in Modern (§7), checked by a test that walks the table (§15.3).
- G3. **One component tree.** A shell arranges, hides and wraps the feature components; it never forks their logic (§4).
- G4. **Classic stays pixel-identical**, proven by visual snapshots taken before the first token change (§5.4, §15.4).
- G5. Real see-through glass on the control layer only, with a scrim behind any text on glass, and fallbacks for reduced transparency, forced colours, reduced motion and browsers without `backdrop-filter` (§5.3, §9).
- G6. A token layer with three independent axes, shell × skin × scheme, so Classic skins slot in later with token files and no component change (§2, §5).
- G7. Classic's first load does not grow beyond the boot switch; Modern's code and styles load only when Modern is on (§12).

**Non-goals**

- No new feature. Things the concept showed that Caotang does not have (a read-only share link, a trash, notes and pictures libraries, a story timeline view, an outline view, codex portraits, relation chips, a codex hover card in the text, the agent profile switcher as a menu) are **not** part of this epic; each has, or would get, its own spec. Where the concept placed one, Modern reserves nothing and shows nothing until the feature ships.
- No skins in this epic beyond the hook (§2.2): no Calm, Glass or Focus token files.
- No change to project files, the bus, the agent, or any setting's meaning. Interface preferences are app-level view preferences and never reach a project, a bundle or an export.
- No custom accent, no resizable or movable windows. (The wallpaper choice came later, in #1091; §5.3.)
- No change to Classic's behaviour, layout or pixels, except the one new radio group in Settings › Appearance.

## 2. Shell, skin and scheme

### 2.1 Three axes

| Axis | Values | Where it is set | What it may change |
|---|---|---|---|
| **Shell** | `classic` · `modern` | `data-shell` on `<html>` | Layout, containers, materials, density, motion, which regions are visible by default. Never what a control does. |
| **Skin** | `default` (Classic's look today); later `calm` · `glass` · `focus`, **Classic only** | `data-skin` on `<html>`, absent for `default` | Token values only: colours, radii, shadows, type, density within Classic's layout. Never a selector that targets a component. |
| **Scheme** | `light` · `dark` | `data-theme` on `<html>` (exists), absent while following the system | Token values only. |

The axes compose by attribute selectors alone. No script computes a colour, and no component reads an axis to pick a style.

### 2.2 The skin hook (built in M3, #304; no skin ships)

- A skin is one CSS file, `apps/desktop/src/tokens/skins/<name>.css`, that redefines semantic tokens (§5.1) under `:root[data-shell='classic'][data-skin='<name>']`, once for light and once for dark (both the system query and `[data-theme='dark']`, as `tokens/classic.css` does). The rules are in `tokens/skins/README.md`. The guard `test/skin-files.test.ts` fails on any selector in a skin file that is not one of those `:root` forms, on a declaration that is not a token `tokens/classic.css` defines, on any at-rule but the dark scheme query and the two `no-preference` queries below, on a motion token (`--dur-*`, `--ease-*`) outside `@media (prefers-reduced-motion: no-preference)`, and on a material token or a colour that is not opaque outside `@media (prefers-reduced-transparency: no-preference)`, so a skin cannot take away what a writer's system asked for.
- A skin loads lazily, as Modern's stylesheet does (§12), and only while chosen: `app/skin.ts` finds every `tokens/skins/*.css` through `import.meta.glob`, each its own chunk.
- The preference is `caotang.skin` in local storage, read before the first paint with the interface (`applyInterface` puts the skin on with the shell). No UI offers it until the first skin ships; until then the key is reserved and ignored: `data-skin` is absent while the key is absent, names `default`, or names a skin that is not in the build. No skin ships.
- Modern has no skin axis in this epic. `data-skin` is ignored, and taken off, while `data-shell='modern'`.

## 3. The preference, the default and migration

### 3.1 Where it is kept

`caotang.interface` in local storage, `'classic'` or `'modern'`, read by a module beside `app/theme.ts` before the first render and applied as `data-shell` on `<html>`. It is not in `AppSettings`, for the reason the theme is not: the shell decides the first paint, which happens before any database is open. A storage failure is not an error; the page then uses the rule below for that visit.

### 3.2 The default rule

Decided by the owner: **new users default to Modern; existing users stay on Classic until they switch.** "Existing" means any sign of earlier use. Resolution is one pure function, `resolveInterface(facts)` (M1), in this order:

1. A stored `caotang.interface` that is `'classic'` or `'modern'` wins.
2. Any other `caotang.*` key in local storage (`caotang.theme`, `caotang.pending.<id>`, the banner dismissal, a folder-memory key) means an existing user: **Classic**.
3. Otherwise the answer waits for the runtime store and the app settings, which the app already waits for behind "Opening your projects…" (`App.tsx`). Any project in the store, or a stored app-settings record, means **Classic**; neither means **Modern**.
4. The answer of steps 2 and 3 is written to `caotang.interface` at once, so the choice never flips on a later visit or on another check.

No workspace is rendered before the answer is known, so the wrong shell never flashes. Step 3 adds no wait: the loading screen is already there for the store.

**Gate until parity (D4).** Step 3's "Modern" applied only once Modern was complete. Until then `resolveInterface` returned Classic at step 3, and Settings › Appearance offered Modern labelled "Preview". A new writer must never meet a shell with a hole in it. The gate was one constant in the resolver (`MODERN_DEFAULT_FOR_NEW_USERS`), removed by M12 (#313): a fresh profile now resolves to Modern, and Settings names it plainly, under a sentence that says new writers start in Modern and earlier ones stay on Classic until they choose.

### 3.3 Switching

Settings › Appearance › **Interface**: a radio group, **Classic** and **Modern**, with one sentence under it: "Classic is the interface Caotang has had so far. Modern shows the page and a few controls, and brings the rest in when you ask for it." The switch is live, with no reload: the same component tree re-renders in the other shell, so an unsaved journal, a running agent turn, an open dialog's draft and the editor's undo history survive (§4.1). Focus stays on the radio. Modern's **⋯** menu and its palette also carry "Switch to the Classic interface"; Classic carries nothing new outside Settings (D11).

### 3.4 Tests and the default

Every existing e2e spec was written against Classic and keeps running against Classic: the suite's default `storageState` sets `caotang.interface` to `'classic'` (`e2e/classic-pin.ts`, M1). Only Modern specs, and `e2e/interface.spec.ts`, which checks the default, start without it; since #313 a spec without the pin that builds its project in Classic chooses Classic first, because a fresh profile starts in Modern.

The workspace frame publishes its committed shell as `data-testid="shell"` and `data-state="classic|modern"`. Unlike `<html data-shell>`, which records the choice before the lazy code and styles finish loading, this state describes the layout actually mounted. A live-switch fixture waits for that state before closing Settings or using the new shell's editor and shortcuts. This inspection signal changes no preference, focus, layout or saved data.

## 4. One component tree

### 4.1 What a shell is

`Workspace` keeps every piece of state and every handler it has today. Its render is split into **regions**, plain values handed to the one workspace tree, which a shell arranges:

```
Workspace (state, handlers, dialogs) ──► regions ──► ShellTree ──► classicArrangement  (entry)
                                                            └──► modernArrangement   (lazy chunk, §12)
```

`regions` holds the feature elements already built (the `Binder` with its footer, `CodexPanel`, `FindingsPanel`, `ActivityPanel`, `TracePanel`, `Inspector`, `EditorPane`, `Corkboard`, the media view, `AgentPanel`, the storage banner, the status message, the save state), the shell actions (§4.2), and the view state a shell needs to arrange them (rail tab, centre view, focus mode, narrow, agent open, the open narrow panel). Both shells render the **same instances**: switching shells re-renders the tree with the other arrangement and does not rebuild state, because the state lives above both and the regions keep their place.

`EditorPane` stays mounted while another view is shown, as it does under the corkboard today, so its undo history, caret and scroll survive a view change in either shell.

Built (M2): `ShellRegions` and `ShellView` in `components/shell/regions.ts`; `ClassicShell` in `components/shell/ClassicShell.tsx` holds the Classic JSX, its rail and centre arrow keys, and the narrow panels' Escape. `Workspace` keeps the state, the handlers, the focus effects and the dialogs, and passes the dialogs to the shell as children, so they sit at the end of the workspace element as before. The storage banner and the status line are built by `Workspace` as region elements; the rail's five panels are built every render and the shell shows the selected one.

**One tree, two arrangements (#698).** Since #698 the frame, the stage, the rail's `nav` (with the box its tabs and panel sit in, the tabpanel `#rail-panel` and the binder footer's place) and the centre's `main` (with the page area, the editor's box and the centre views) are drawn **once**, by `ShellTree` in `components/shell/tree.tsx`, at fixed, keyed places. A shell is an **arrangement**: a plain function of the regions (`ShellArrangement` in `components/shell/arrangement.ts`) that says which classes, ids, attributes and handlers each of those hosts wears and which chrome it puts before, between and after them. `classicArrangement` (`ClassicShell.tsx`) is in the entry; `modernArrangement` (`modern/modern-shell.tsx`) is in the `modern-shell` chunk, so Classic's first load carries none of it (§12).

A live switch (Settings › Appearance › Interface) re-renders the tree with the other arrangement and **never remounts** the manuscript's regions: the binder and its footer, the rail's panels, the editor (its undo history, caret and scroll) and the centre views stay the same elements. What a switch may still remount is a shell's own chrome — the toolbar, the ornaments, Scene info and the inspector, the companion window or the agent drawer, the notices and the palette — and a media view's document modes, which `DocumentModeScope` (`components/DocumentModes.tsx`) draws as the same elements in both shells while their context values differ. The windowed desktop (window-manager.md) is a third arrangement, `windowed`, which does not draw the shared hosts at all, so turning Modern's Windows switch on or off does remount them.

Classic's hosts wear transparent wrappers (`display: contents`, `styles/shell.css`), which take no box of their own, so its grid and flex layout is the one it always had; Modern's stage children keep their order, classes and ids. A shell's own state that lives outside the regions — Modern's sidebar (`modern/sidebar-store.ts`), the pin, Scene info, the windowed switch and the window's size — tells the tree to read the arrangement again through `notifyShellArrangement`. `apps/desktop/test/shell-tree.test.tsx` mounts the real `Shell`, switches Classic → Modern → Classic and asserts the same DOM nodes; `e2e/interface.spec.ts` does the same in a browser.

### 4.2 Shell actions

One list, `app/shell-actions.ts` (pure, M2): each action has an id, its visible words, its handler, `disabled`, an optional `KeyAction` for its shortcut label, a group (project, writing, agent, output, app) and whether it exists in the narrow layout. The Classic toolbar, Classic's narrow **More** menu, Modern's **⋯** menu and the palette's commands render from it. The eleven Classic actions are: Projects, Project details, Undo, Focus mode, Skills, Instructions, Compile…, Export bundle, Save to folder (only where the browser has a folder picker), Settings, and the theme. A test fails if any surface lists an action that is not in the list, or the list holds one no surface shows.

Built (M2): `shellActions(facts, handlers)` returns the list in that order; `handlers` is a record keyed by action id, so an action without a handler does not compile. An action also carries `toolbarLabel` (Classic's **Focus**), `hint` (a toolbar button's title, with the chord where Classic shows one, from `shortcutLabel`), `ariaLabel` (the theme) and `pressed` (focus mode). Undo carries the `undo` chord and Focus mode `focus-mode`; Classic's toolbar and More menu draw neither, as before. `CLASSIC_TOOLBAR` places the actions in the wide toolbar (Projects at the start, Project details as the project's name, the rest at the end), and `classicMenu` builds the More menu with a rule before each of `CLASSIC_MENU_SECTIONS` after the first (project and writing share the first section, as the menu always had). Every action exists in the narrow layout. The test is `e2e/unit/shell-actions.spec.ts`.

### 4.3 Rules

1. A **feature component never reads the shell.** A component that sits in different containers takes a container fact, never a shell name: `AgentPanel` gets `placement: 'drawer' | 'window'` (in a window it is always open and its drawer toggle is not drawn); `CodexPanel` and `Inspector` lay themselves out by container queries on their own width. A guard test fails when a file outside `components/shell/` imports the shell context or compares against `'modern'`.
2. A shell **may** rearrange regions, hide a region behind a control, and add **shell-only containers**: in Modern `Stage`, `Page`, `Ornament`, `GlassPopover`, `Sidebar`, `CompanionWindow`, `Palette`, `Toast` and the `morph` helper, all under `components/shell/modern/`.
3. A shell **never** re-implements feature logic. Modern's Board is `Corkboard`; its Codex view is `CodexPanel`; its scene info is `Inspector`; its agent is `AgentPanel`; its compile sheet is `ExportDialog`. Where Modern shows an existing control in a new place (the review's Accept and Reject near a marked change, §8.7), it calls the same handler the original control calls.
4. Identity for tests and assistive technology: a control keeps its accessible name in both shells. Modern may add icons and change layout; it does not rename **Compile…**, **Undo** or a rail tab.

## 5. Tokens and materials

### 5.1 Tiers

1. **Primitive** values: raw colours and numbers, private to a token file.
2. **Semantic** tokens: what every component's CSS uses. Shells, skins and schemes redefine these.
3. **Component** aliases: rare local names (`--card-w`), defined from semantic tokens in the component's own sheet.

The existing names (`--paper`, `--panel`, `--raised`, `--ink`, `--ink-soft`, `--muted`, `--line`, `--line-strong`, `--accent`, `--accent-ink`, `--accent-soft`, `--danger`, `--danger-soft`, `--warn`, `--focus`, `--suggest-*`, `--dot-empty`, `--shadow`, `--radius`, `--ui`, `--manuscript`, `--rail-w`, `--inspector-w`) **are** the Classic semantic colour, type and layout tokens and keep their names and values (D6). They are not renamed: 388 uses in `styles.css` and 90 in `features.css` would churn for nothing. New semantic tokens are added beside them for what has no token today:

| Group | Tokens (Classic value = today's literal) |
|---|---|
| Surfaces | `--surface-app` (= `--paper`), `--surface-page` (= `--paper`), plus the existing `--panel` and `--raised`; `--surface-sunken` waits for M4, since no Classic literal stands for it |
| Status | `--ok`, `--ok-soft`, `--review`, `--review-soft` (existing, moved from `features.css`); `--warn-soft` waits for M4, since no Classic literal stands for it |
| Shape | `--radius-xs` 4 px, `--radius-sm` 6 px, `--radius-md` (= `--radius`, 8 px), `--radius-lg` 12 px, `--radius-pill` 999 px; Modern adds `--radius-page`, `--radius-sheet`, `--radius-ornament`, `--radius-control`, `--radius-inner` |
| Space and density | `--space-1` … `--space-6` 2, 4, 6, 8, 12, 16 px; `--control-h` `auto` (Classic sizes a control by its padding); `--control-pad-x` 12 px (a button's side padding); `--target-min` 24 px (WCAG 2.5.8); `--row-h` 30 px (a binder row) |
| Elevation | `--elev-0` (none), `--elev-1` (= `--shadow`), `--elev-2` (`--shadow` and `0 8px 24px` at 12%), `--elev-3` (`--shadow` and `0 12px 40px` at 18%) |
| Focus | `--focus-width` (2 px), `--focus-offset` (2 px), `--focus-halo` (none in Classic) |
| Motion | `--dur-1`, `--dur-2`, `--dur-3`, `--ease-standard`, `--ease-spring` (Classic: `--dur-2` 0.2 s and `--ease-standard` `ease`, the narrow drawer's and sheet's; `--dur-1`, `--dur-3` 0 s and `--ease-spring` `ease`, since Classic has no such motion; every duration 0 s under `prefers-reduced-motion: reduce`) |
| Type scale | `--text-xs` … `--text-xl` 11.5, 12, 12.5, 13, 14 px; `--leading-ui` 1.45; `--leading-prose` 1.7 (the manuscript column) |
| Material (Modern only; Classic defines them as solid so a stray use renders sanely) | `--mat-glass-bg`, `--mat-glass-blur`, `--mat-glass-saturate`, `--mat-glass-edge-hi`, `--mat-glass-edge-lo`, `--mat-thick-bg`, `--mat-thick-blur`, `--mat-frost-bg`, `--scrim`, `--wallpaper` |

### 5.2 Files and cascade

- `tokens/classic.css` holds the Classic values, light and dark, in the entry stylesheet (it is the `:root` blocks of `styles.css` and `features.css`, moved, imported first by `main.tsx`; built in M3). `styles.css`, `features.css` and the component sheets stay unlayered and keep their selectors. `e2e/unit/token-parity.spec.ts` checks that every semantic token is defined in Classic light and in both Classic dark blocks, resolves there, and keeps its Classic value.
- `tokens/modern.css` and `shell-modern.css` are in Modern's lazy CSS (§12). Every selector in them starts with `:root[data-shell='modern']`, which a guard test checks (M4). That prefix outranks Classic's unprefixed rules deterministically, so Modern overrides by specificity, never by load order, and Classic never sees a Modern rule even if the file is cached.
- Modern changes most of a feature's look through token values; the few component overrides (a button's capsule shape, a tree row's height) live in `shell-modern.css` under the same prefix. Classic's shell frame (`.workspace` grid, `.toolbar`, `.rail`, the inspector column, `.center-switch`, `.status-line`, the narrow drawer and sheet) needs no scoping: Modern does not render those containers, so their rules match nothing.
- Modern's styles use logical properties only (`inset-inline-start`, `margin-inline-end`), the guard of i18n.md §5.1.
- Modern's controls (buttons, fields, selects, checks, radios, switches, segmented, disclosures, badges, help text, empty states) are one kit, `controls-modern.css`, applied by selector to Classic's markup: [modern-controls.md](modern-controls.md).

### 5.3 Materials (Modern)

| Material | Used for | Recipe (starting values from the concept; the values M4 settled follow the table) |
|---|---|---|
| **Paper** | The manuscript page, board cards, the codex detail | Opaque `--surface-page`; never glass. `--radius-page` 36 px, `--elev-3`. |
| **Glass** | Ornaments, the binder tab bar, the view lens | Light `rgba(255,255,255,.14)`, dark `rgba(30,28,44,.18)`; `backdrop-filter: blur(9px) saturate(185%)`; an inner top highlight (`--mat-glass-edge-hi`) and bottom edge; a light-catching rim drawn as a masked gradient border. A pointer-following specular highlight is decoration, set through the CSSOM (§11), off under reduced motion and reduced transparency. |
| **Thick glass** | The scene-info popover, the **⋯** menu, the palette, the agent window, sheets and dialogs, toasts | Light `rgba(255,250,248,.40)`, dark `rgba(22,20,34,.46)`; `blur(22–24px)`. Any run of text sits on it or on a `--scrim` chip. |
| **Frost** | The board's wall behind its paper cards | `--surface-page` at about 62% with `blur(30px)`. |

**Settled in M4 (#305).** The computed contrast test (`e2e/unit/theme-contrast.spec.ts`, §9.3) changed the concept's dark values, which fell under 4.5:1 over the night sun: the dark **scrim** is `rgba(14,12,24,.56)` (from .34), dark **thick glass** `rgba(22,20,34,.64)` (from .46) and dark **frost** `rgba(28,27,33,.68)` (from .62). The light values stay the concept's (glass .14, thick glass .40, frost .62, scrim .30). The **focus ring** is two-tone and meets 3:1 on every surface: `#3730a3` in light and `#bcb7ff` in dark, each with a halo. The values live in `tokens/modern.css` as per-scheme primitives (`--m-*`) that the material tokens name, so each fallback below changes tokens only.

**Scrims and contrast.** Text and icons never sit on thin glass alone. Labels on an ornament sit on a `--scrim` (light `rgba(255,252,250,.30)`, dark `rgba(14,12,24,.34)`) or on thick glass. The concept's text glow is decoration and is not counted toward contrast. The bar is computed, not eyeballed (§9.3).

**Wallpaper.** The writer chooses it in Settings › Appearance › Wallpaper (#1091): one of six built-in pairs, each a light and a dark SVG that follow the theme (**Harbour**, the concept's dawn and night harbour and the default; **Mountains**, **Dunes**, **Lake**, **Meadow** and **Tide**), or a picture of their own. Each built-in is a hashed SVG asset (`components/shell/modern/wallpapers/<id>-<scheme>.svg`, `img-src 'self'`), never inline markup and never fetched elsewhere, named only by its own rule in `wallpapers.css` under `data-wallpaper='<id>'` on `<html>`, so the stage loads only the chosen one (Settings shows small previews of all of them while Appearance is open). A wallpaper is decorative (`aria-hidden`, no alt), drawn once, fixed, and never animated. It is repainted with every full repaint of the stage, on the CPU where there is no GPU, so its wide colour glows are radial gradients and a blur filter stays small (a standard deviation of at most 18 in the drawing's units): a 70 px blur cost about 2 s a frame at 3840 × 2160. The choice is kept in this browser's local storage (`caotang.modern.wallpaper`, the built-in's id; no key is the harbour) and applies to the stage, the projects screen and the windowed desktop; Classic has no wallpaper.

**The writer's own picture.** **Use my own picture…** takes a JPEG, PNG, WebP, AVIF or GIF of at most 40 MB, scales its longer edge to at most 2,560 px and saves it again as a JPEG (which drops its metadata) into this browser's app database (`modern.wallpaper.picture`), never into a project, a bundle or an export; the code that does so is a lazy chunk (`app/wallpaper-picture.ts`). It measures the picture on a 32 × 20 copy, as the backdrop blur sees it, and `app/wallpaper-glass.ts` runs §9.3's pairs over every colour of that copy: where the scheme's scrim, thick glass or frost would leave text or a focus ring under its floor, that material is made denser in steps of 0.02 opacity until every pair passes (at full opacity it is a solid tint, which passes over anything). The densities for both schemes are kept with the choice (`caotang.modern.wallpaper.picture`, with whether the picture is shown) and set on `<html>` as `--wp-<material>-<scheme>` before the first paint, so the glass is right before the picture has loaded; without a measurement the materials are solid. While a picture is kept it is a choice of its own (**My picture**) beside the built-ins, and **Remove my picture** deletes it and returns to the chosen built-in. The fallbacks below apply over a picture as over a built-in.

**Fallbacks** (each turns every glass material into an opaque surface with the same contrast, and hides the specular and the glow):

- `@media (prefers-reduced-transparency: reduce)`;
- the app's **Reduce transparency** switch in Settings › Appearance, applied as `data-transparency='reduced'` on `<html>` and kept in local storage (`caotang.modern.transparency`);
- `@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))`;
- `@media (forced-colors: active)`: system colours, a 1 px `CanvasText` border on every container, no shadows, no wallpaper.

**Performance.** No blur on the page or anything that scrolls with the text. At most four blurred layers are visible at once (two ornaments, the tab bar, one popover or window). Animations touch `transform` and `opacity` only, except the page's own width change during a view morph (§8.3), when nobody is typing. M4's pull request records a typing-latency trace on a 2,000-word scene in Chromium against Classic and states the difference.

### 5.4 Classic stays pixel-identical

- M1 commits Classic visual snapshots (§15.4) **before** any token work.
- Every literal that becomes a token gets a token whose Classic value equals that literal. A literal that fits no scale step stays a literal or gets its own component alias: Classic is not rounded to a scale.
- Token migration moves one area at a time (shell frame, binder, agent panel, dialogs, media; M3 did each in its own commit) and must leave every Classic snapshot unchanged at a zero-pixel threshold.
- The `:root` colour values do not change at all. `e2e/unit/theme-contrast.spec.ts` keeps reading them.

### 5.5 Geometry and motion (Modern values)

Concentric radii: inner radius = outer radius − padding. `--radius-ornament` 30 px with 6 px padding gives `--radius-control` 24 px; `--radius-sheet` 32 px with 12 px padding gives `--radius-inner` 20 px; `--radius-page` 36 px. One accent (`#5145d8` light, `#8f87ff` dark in the concept; M4 checks it on every surface), hierarchy by type, not boxes; no hairline grids.

Motion: `--dur-1` 120 ms (hover, press), `--dur-2` 240 ms (close), `--dur-3` 520 ms (open, morph); `--ease-spring` `cubic-bezier(.3,1.22,.42,1)`, `--ease-standard` `cubic-bezier(.32,.72,0,1)`. Under reduced motion every duration is 0, except a 120 ms opacity fade where an element appears in place.

## 6. Region map

| Region | Classic | Modern (960 px and wider) |
|---|---|---|
| Frame | A grid: toolbar, rail, centre, inspector | A **stage**: the wallpaper, and everything floating on it |
| Page | The centre column | One floating **page** of paper, centred in the space left by the sidebar and the agent window; its width follows the view (Write about 780 px, Board about 1,120 px, Codex about 1,000 px, clamped to the space) and its height the window (top about 11% of the height, at least 84 px; bottom leaving room for the bottom ornament) |
| Top ornament | — | A glass capsule centred on the page's top edge: the **title capsule** (project name, the breadcrumb of the scene, today's target ring, a dot for an open finding or a save problem), which opens **Scene info**, **+ New** (the surface's one primary; §7.8) and **⋯**. In Board it adds the board's own view controls; in Codex it shows the codex heading |
| Bottom ornament | The centre's Editor / Corkboard radio group, and the toolbar | A glass capsule centred on the page's bottom edge: **Write**, **Board**, **Timeline**, **Codex**, **Pictures** (one radio group, always visible, a glass lens sliding to the current one; below 1,180 px icons with tooltips; a hall may reorder them, never drop one), then **Ask** and **Search** with its shortcut |
| Binder | The rail, always shown | A slim glass **tab bar** at the inline-start edge (**Binder**, **Findings** with its open count, **Agent**, and a decorative minimap of scene status dots) that grows into a **sidebar** the page's height; **Keep open** pins it |
| Inspector | The right column, always shown | **Scene info**, a thick-glass popover from the title capsule; **Keep open** docks it as a companion panel beside the page |
| Status line, word count, save state | The editor's footer, the toolbar's save state, the status line at the bottom | Counts and the save state in Scene info and the title capsule's ring; messages in a **toast** capsule at the top centre (§8.6); a failed or conflicting save is never only in a popover (§8.6) |
| Agent | A drawer at the bottom of the centre | A **companion window** of thick glass beside the page, which moves over to make room |
| Toolbar actions | The toolbar | **⋯** (§4.2), and the palette |
| Dialogs and menus | Dialogs and context menus | The same dialogs and menus in thick glass; a dialog opened from a control morphs out of it |
| Projects screen | `Home` on the paper colour | `Home` on the wallpaper, its sections on paper |

Below 960 px see §13.

The stage itself never scrolls (`overflow: clip`): bringing something into view, such as a new draft's Apply bar, scrolls only the panel or page that holds it and never the whole screen.

### 6.1 Slots (built in M4, #305)

`modernArrangement` (`components/shell/modern/modern-shell.tsx`, the `modern-shell` chunk) is the stage, the skip link, the page and seven **slots**, the places the later Modern issues fill. They are one object, `MODERN_SLOTS` in `components/shell/modern/slots.ts`, with one line per slot, so the parallel issues merge without touching each other: an issue builds its component under `components/shell/modern/`, changes only its own line, and deletes the provisional (`Interim…`) file it replaces. Nothing else in the arrangement changes. Since #698 the slots are chrome drawn around the shared hosts (§4.1): the page is the tree's `main` and the binder is its `nav`, so the `sidebar` slot is a flag (`sidebar: true`) that says whether the tab bar is there, and `binder-sidebar.tsx` gives the tree Modern's rail.

| Slot | Owner | What M4 ships in it | DOM place (§9.1) |
|---|---|---|---|
| `notices` | #311 | `InterimNotices` (the status line, the storage notices) | after the skip link |
| `topOrnament` | #306 | `InterimTopOrnament` (the project's name, the save state, the **More** menu) | before the binder |
| `sidebar` | #307 | `InterimSidebar` (the binder on paper) | before the page |
| `bottomOrnament` | #306 | `InterimBottomOrnament` (the centre views as one radio group) | after the page |
| `sceneInfo` | #308 | nothing (the inspector waits for Scene info) | after the bottom ornament |
| `companion` | #309 | nothing (the agent drawer stays at the page's foot) | after Scene info |
| `palette` | #310 | nothing | last, before the dialogs |

**Props.** Every slot is a `ModernSlot`, a component of `ModernSlotProps` `{ regions, pageId }`: `regions` is the `ShellRegions` (the same feature elements Classic shows, and the view state), and `pageId` is the page's id, `'modern-page'` (`PAGE_ID`), for a control that moves focus to the page or names it with `aria-controls`. A slot never reads the interface (§4.3 rule 1); it is Modern by being here. A `null` slot renders nothing; the sidebar slot is drawn only when the rails are shown and the window is not narrow. `modernArrangement(regions)` takes no props: it reads `MODERN_SLOTS` and `modernLayout` itself, so there is no `slots` or `geometry` prop to pass.

**Geometry.** Room a slot takes from the page is not the slot's business: it is the stage's **geometry**, of type `StageGeometry` (`components/shell/modern/geometry.ts`), which #306's `modernLayout` computes; the arrangement puts it on the stage host the tree draws. Its fields, in CSS px, are `pageWidth` (default 780), `pageTop` (default max(84, 11% of the height)), `pageBottom` (the bottom ornament's room, default 112), `areaStart` (the sidebar's room, default 0, or the sidebar's width while the tab bar is shown, `has-sidebar`) and `areaEnd` (the companion window or a docked Scene info, default 0). `geometryProperties` turns it into the custom properties `shell-modern.css` reads (`--page-w`, `--page-top`, `--page-bottom`, `--area-start`, `--area-end`), written through the CSSOM (React's `style` prop, which `style-src 'self'` does not govern, §11); a field left out keeps the stylesheet's default.

## 7. Inventory: every surface and its Modern home

Every row must stay reachable. "Same" means the same component and handlers in a Modern container. M12's reachability test encodes this table as data (`MODERN_HOMES`) and walks it.

### 7.1 Shell and toolbar

| Classic surface | Modern home |
|---|---|
| **Projects** (toolbar) | **⋯** › Projects; palette |
| Project name → **Project details** (title, author, language, ISBN, cover) | **⋯** › Project details; palette; the title capsule's project name line inside Scene info links to it |
| **Undo** (toolbar, with its label as title) | **⋯** › Undo, with the same label; Ctrl+Z as today; palette |
| **Focus** / Ctrl+Shift+F | **⋯** › Focus mode; Ctrl+Shift+F; palette (§8.8) |
| **Skills** | **⋯** › Skills; palette; the agent window's "skills are waiting" note (same) |
| **Instructions** | **⋯** › Instructions; palette |
| **Compile…** | **⋯** › Compile…; palette; the Export dialog morphs out of its opener |
| **Export bundle** | **⋯** › Export bundle; palette |
| **Save to folder** (Chromium) | **⋯** › Save to folder; palette |
| **Settings** | **⋯** › Settings; palette (each section by name) |
| Theme toggle | **⋯** › Appearance: Light / Dark, Reduce transparency, Interface; palette |
| Save state (and **Export a backup** on failure) | Scene info (state in words); on failure or conflict a persistent toast with **Export a backup**, and a dot on the title capsule (§8.6) |
| Status line (messages, inline link, **Dismiss**) | Toast capsule with the same text, link and **Dismiss** (§8.6) |
| Storage banner (**Export a backup**, **Learn why**, **Dismiss**) | A glass notice above the page with the same words and buttons |
| Stale-tab notice, folder-save questions, delete confirm, not-empty folder | Same dialogs, thick glass |
| Binder's media items (New screenplay scene, storyboard, dialogue or comic here) | **+ New** in the top ornament (§7.8); Ctrl+Shift+N; palette › New; the binder's menu keeps them |
| Narrow toolbar (**Binder**, **Inspector**, **More**) | §13 |

### 7.2 The rail

| Classic surface | Modern home |
|---|---|
| **Binder** tab: tree, rename, drag and drop, row menus (new items, media items, status and label pickers, vocabulary, **Edit synopsis**, agent access, delete), **Actions for …** buttons | Sidebar › Binder (same `Binder`). **Edit synopsis** opens Scene info on the synopsis |
| Script import actions above the tree | Sidebar › Binder, above the tree (same) |
| Binder filter bar and **Ctrl+Alt+F** | Sidebar › Binder; Ctrl+Alt+F opens the sidebar and focuses the filter |
| Binder footer: saved filters, goals, sprint timer, totals, **History**, kept words of a stopped tab | Sidebar › Binder, in one disclosure **Goals and sprint** under the tree (same `BinderFooter`); the put-back of kept words is also announced as a toast, so it is not missed while the sidebar is closed |
| **Codex** tab (list, filters, entry editor, appearances, visual references) | The **Codex** view: the page morphs to the codex, list and entry side by side (same `CodexPanel`, laid out by width). A mention chip anywhere opens it on that entry |
| **Activity** tab and its export | Sidebar › Activity |
| **Trace** tab and its export | Sidebar › Trace |
| **Findings** tab (scan, model review, groups, history, knowledge, dismissal picker), with its count | Sidebar › Findings, with the count on the tab and the title capsule's dot; Scene info lists the open findings of the scene with **Show in Findings** |

The sidebar's own tabs are **Binder**, **Findings**, **Activity** and **Trace**, a tablist with Classic's keys. The tab bar's **Binder** button opens it on Binder, **Findings** on Findings (its count shown on the closed bar), and **Agent** on whichever of Activity and Trace was used last (#479). Modern's shell keeps that last log while its wide sidebar and narrow drawer remount on resize.

### 7.3 The centre

| Classic surface | Modern home |
|---|---|
| **Editor** / **Corkboard** / **Timeline** / **Pictures** radio | **Write** / **Board** / **Timeline** / **Pictures** in the bottom ornament (same radio semantics, with **Codex** between Timeline and Pictures; #475). **⋯**'s View section only points to the bar for one release |
| Editor: the scene, its title, the load banner, the empty state (**New document**, **New chapter**) | The page in Write (same `EditorPane`) |
| Ghost bar (draft preview: apply, discard) | Same, on the page under the draft as one raised surface: **Apply** is the one primary, **Retry** and **Discard** are in its **More** disclosure (`.k-more`), and the words say only what the draft is (#361) |
| Review bar (**Previous**, **Next**, **Accept**, **Reject**, **Accept all**, **Reject all**) | Same bar on the page: **Previous** and **Next** as chevrons, **Accept** the one primary, **Reject** beside it, **Accept all** and **Reject all** in its **More** disclosure (`.k-more`, #361); optionally also near the focused change (§8.7) |
| Editor footer: word count, daily target quick-set and session ring | Scene info › Progress (same `TargetQuickSet`); the ring also on the title capsule |
| Corkboard (cards, S/M/L zoom, synopsis edit, card menu, keyboard reorder) | Board view (same `Corkboard`), the zoom in the top ornament |
| Screenplay scene (Script / Source / Pages, element menu, preview, chords) | Write view (same `ScreenplayView`), its mode switch beside the title capsule in the top ornament |
| Storyboard (shot board, coverage, lightbox, prompt packs, zoom) | Board view when a storyboard is selected (same `StoryboardView`) |
| Dialogue container (graph, Ink text, Ink gate) | Write view (same `DialogueView`), Graph / Ink beside the title capsule in the top ornament |
| "Open on desktop" notices | §13 |

The editor's **Insert picture** label shares the manuscript's logical start edge without shrinking its target. Comic pages keep their empty-panel guidance visible and wrapped inside each panel, including in German; Modern does not suppress that sentence (#383).

### 7.4 The agent drawer

| Classic surface | Modern home |
|---|---|
| Header: the panel's title, **Mode** radio group, **Stop**, open and close | Companion window header: **Agent**, **Mode**, **Stop**, **Close** (the drawer toggle is not drawn) |
| Intent box, slash list, `@`, Enter / Ctrl+Enter / Esc | Window footer (same `CommandComposer` and keys) |
| Demo intents, turns, status cards, plan and plan-offer cards, task checklist, ask-backs, findings, held plan, report, turn menu (restore, rewind), turn review, **Save as macro…**, queue, notes sent during a turn, background tasks, interrupted runs, task offers, recurring tasks, skills note, command notes | Window body, in order (same components) |

### 7.5 The inspector

| Classic surface | Modern home |
|---|---|
| Title, synopsis (`#inspector-synopsis`), status and label, keywords | Scene info, first section (same ids) |
| Notes | Scene info › **Notes** disclosure |
| Export style, codex attachments and mention chips, scene declarations (POV, day, duration, after, expected present, timeline mode, threads, knowledge), dialogue container, story part, goals, dialogue meta | Scene info › **Story details** disclosure (same `InspectorSections`) |
| Empty state and its demo intents | Scene info when nothing is selected |

Built (M7, #308): Scene info (`components/shell/modern/scene-info.tsx`) is a non-modal thick-glass `role="dialog"` named Scene info (id `modern-scene-info`) holding the same `Inspector` with `grouping="disclosures"`: head, synopsis (`#inspector-synopsis`), status and label, keywords; **Notes** and **Story details** as `<details>` disclosures; **Progress** (`regions.progress`: `TargetQuickSet` and the save state in words, with **Export a backup** on failure). It opens with the project's line, its name a capsule that opens Project details (#313). The routes (**Edit synopsis**, Ctrl+Shift+Y) send `requestInspector('synopsis')` (`app/inspector-request.ts`, a cancelable window event), which Scene info answers synchronously; Classic ignores it, since its inspector is always shown. **Keep open** (`caotang.modern.sceneInfoDocked`) docks it at the inline-end edge. Its glass is a child layer, not the dialog, so its fixed-position pickers keep the viewport as their containing block.

### 7.6 Dialogs, Settings, Home

| Classic surface | Modern home |
|---|---|
| Export (recipes, preview, proof), Project, Skills, Instructions and memory, Vocabulary, Save as macro, Encoding review, Recovery, Twee import, Ink gate, every Confirm and Choice dialog, context menus | Same components; container and menu styles from the material layer |
| Settings, all ten sections | Same; Appearance gains **Interface**, **Reduce transparency** and **Reduce motion** |
| Home: new project, the leave suggestion, projects list (open, rename, remove), bring a project in, first-run card, Settings | Same `Home` on the wallpaper (M10) |

Built (M10, #311): every dialog, Settings, the context menus and Home are sheet glass (dialogs .78/.86 over a .40/.50 veil, menus and toasts .84/.91, values computed in `e2e/unit/modern-surfaces.spec.ts`) that grows out of its opener and shrinks back into it (`morph.ts`), or fades under reduced motion; their controls are 44 px. The stale-tab notice stays a modal dialog (reached by the walk from a second tab, #313).

Home's text and button labels wrap within their available width, including unbroken expanded locale text. Its demo actions stay inside their column, so Home does not introduce page overflow behind narrow Settings.

### 7.7 Keys

Every chord in ui-modules §2.5 and §5.6 and the screenplay chords keeps its meaning in Modern (§8.9). The browser app does not take Ctrl/Cmd+1–5 from browser tabs, or Ctrl/Cmd+Shift+1–3 from screenplay elements and macOS screenshots (#483). **Search** or Ctrl+K (Cmd+K), then the view's name, **Binder**, **Findings** or **Agent**, reaches each place without a numbered chord. **Agent** with the **Sidebar** detail opens the last Activity or Trace tab; **Ask the agent** opens the companion window. A sidebar request opens it even when that tab is already selected. The guide's Keyboard table is the shortcut sheet, in English and German. There is no Electron host in this build; dedicated native chords need a host-specific decision, not browser interception.

### 7.8 Creation: one **+ New** (#477)

One pure model, `app/new-menu.ts`, lists what a writer can make: **Write** (Scene, Chapter) and **Script and story** (Screenplay scene, Dialogue (Ink), Storyboard, Comic), each with one short line. It feeds the top ornament's **+ New** (`components/shell/modern/new-menu.tsx`, test id `new-menu`, items `new-<kind>`), the palette's **New** group, and Classic's **New document ▾**. The binder's context menu keeps its "… here" items as shortcuts.

- **Target chapter:** the chapter the selection is in, else the open document's, else none, and then a new chapter (`Chapter N`) is made first, so no create stops at "needs a chapter". A chapter is a plain folder in the manuscript, never a storyboard or a comic book. A new chapter goes beside the target. The menu's last line says where things go.
- The new item is selected and opened (a document or dialogue in Write, a folder on the Board); a refusal from the bus reaches the status line.
- **Ctrl+Shift+N** (Cmd+Shift+N) opens the menu in Modern where the browser yields the chord (Chrome keeps it for a private window); the palette's New group is the path there.
- Halls (#430) reorder the kinds (`orderNewKinds`) and the views (`orderViews`) through `ShellRegions.create.order` and `viewOrder`; nothing is removed.
- Not yet: imports inside the menu, a **Change** parent picker, and Shot/Page first inside a storyboard or comic.

### 7.9 Document modes (#476)

The title capsule leads with the open document's type icon. Only a document with modes supplies a segmented radio group beside it: **Script · Source · Pages** for a screenplay, **Graph · Ink** for a dialogue. Prose, storyboards and comic pages add no modes. The existing feature owns the mode and its handlers; `DocumentModes` portals the same control into the ornament's `DocumentModeOutlet`, through a container provider that knows no shell name. It stays inline in Classic, where screenplay modes keep their page-header home and dialogue keeps its graph and Ink text side by side. The ornament uses DOM focus and key listeners so portalled controls participate in its one roving tab stop; each radio group keeps its own arrow keys.

Graph shows the branch graph, outline and findings; Ink shows the full-width source editor. Clicking a graph node or revealing a quoted finding opens Ink at the passage. Switching modes never replaces the draft or the autosave lane. On a narrow screen the screenplay group takes a second row under the title, with the page moved down to clear it; the existing desktop-only dialogue notice has no modes.

## 8. Interaction model

### 8.1 Ornaments

An ornament is a glass capsule that floats half over the page's edge. The top one is `role="toolbar"` named "Scene"; the bottom one is a `nav` named "Views and tools" holding the view radio group and the two buttons. Its inline start lands on the pixel grid: the capsule is as wide as its content, so half its width is a fraction, and an ornament centred on a fraction gives the text and icons inside it two possible rasters — their sub-pixel phase, or the integer-snapped one Chromium paints when a run ends up in a layer of its own — which is what made the German sidebar snapshot flake (#644). Tab enters an ornament, the arrow keys move inside it (the APG toolbar and radio patterns), Tab leaves. Every control is at least 44 px (the concept's 48 to 64 px is the target), labelled with words and an icon; when the labels would not fit (a long interface language, a narrow window) a container query drops the words to icons with the words kept as the accessible name and the tooltip, never truncating a word.

Where the top ornament has no room for both (the Binder pinned beside the agent), the saved words wrap onto more lines before the project's name is cut short, and neither slides under **+ New**.

### 8.2 Popovers

Scene info, **⋯** and the agent's profile line are popovers: one at a time, anchored to their opener, flipped and clamped into the viewport by script (CSSOM positions, §11; CSS anchor positioning is not yet in every engine the suite runs). Scene info is a non-modal `role="dialog"` that takes focus on its first field; **⋯** is a `role="menu"` with Classic's menu keys. A click outside, Escape, or the opener closes it, and focus returns to the opener (decisions.md, "Panels return focus to their opener"). Escape in a field first commits the field, as Classic's Escape does. Escape closes Scene info from anywhere in the shell, not only from inside it: focus moves into the panel a frame after it opens, so an Escape pressed before that closes it all the same, and the key is spent, so the surfaces outside it (the sidebar, the agent window, the workspace's own keys) read it as answered and only the popover closes. The key stays with whatever answers it first (§8.11): an input method's Escape, a modal dialog, a list, a combobox whose popup is open (the Intent box's commands), a control being edited (a queued message, an inline rename, the timeline's change panel), a surface that marks itself as an Escape owner (`data-escape-owner`, the Save as command form), a turn's open rewind menu, the daily-target form, a Modern disclosure that has the focus, and any open menu or popover that answers Escape from anywhere — the shared `Menu`, an ornament's glass popover, the agent's Sessions popover — wherever the focus is, on the control that opened it too; a glass popover that is only shrinking back into its opener is `inert`, with the menu inside it, and has no key left to answer, so Scene info closes; and a key another surface has already answered closes nothing here, the Modern disclosure dismissal included. A docked panel is not a popover, so a key that lands outside it is left to whatever has it; and the Escape that brings focus mode's faded chrome back closes nothing, whether it lands inside the panel or outside it (§8.8): focus mode marks that key and the stage's own state says the same (`focus-reveal.ts`), so the panel reads the same answer whichever of the two window listeners runs first, and once the chrome is shown the panel answers Escape as it always does, as does a key that lands outside it.

### 8.3 Morph

Modal ownership is shared with Classic through `ui.modal-stack` ([ui-modules.md §0.4](ui-modules.md#04-modal-ownership-and-focus)). Dialogs escape inert sidebars; equal-priority arrivals stack, confirmations precede feature dialogs, and the stopped-tab notice wins without unmounting the input underneath. Nonmodal notice capsules become visually hidden and inert while a modal owns focus (`data-state="covered"`); current notices return as `visible` on close. Workspace errors survive later informational reports until dismissed or replaced by another error in either shell; action-needed informational reports are held while covered. Notice updates retain their announcement urgency inside the top modal. Skills review no longer shares its edge with readable background toast text (#513); sheet, veil and morph tokens do not change.

A popover, sheet or window grows out of the control that opened it and shrinks back into it: a FLIP animation through the Web Animations API from the opener's rectangle to the target's, `--dur-3` with `--ease-spring` to open and `--dur-2` to close, the content fading in after the first third. Focus moves when the animation starts, not when it ends, and the target is interactive at once. A view change morphs the page: its position and size transition through custom properties set by the layout function, the old view fades and scales out, the new one fades in; the editor stays mounted (§4.1). Under reduced motion nothing moves: a popover appears with a 120 ms fade and a view changes at once. The View Transitions API may replace the page morph later; nothing depends on it.

### 8.4 Layout

One pure function, `modernLayout({ viewport, view, sidebar, agent, info })` (M5), returns the page, ornament, sidebar and window rectangles, as the concept's `layout()` does, so geometry is unit-tested and the components only apply it. The page shrinks before anything overlaps it. From 1,280 px down the agent window and a docked Scene info overlap the page as sheets at the inline-end edge with a scrim, instead of pushing it.

Above 1,920 CSS px, the page and companion increase their requested widths with the viewport, within caps, using the same
geometry to place them and reserve their space. The companion keeps its header and prompt controls outside the transcript
scroller. Expanded request context has a bounded scroll area; a goal form keeps its header and actions outside its field scroller. Persistent notices sit in the
page's column, clear of docked panels. At 1,200–1,280 CSS px they leave room for the agent sheet at the inline end; at 960–1,199 CSS px
in windows taller than 640 px the agent sheet starts below the notice row.
When a docked panel would crowd the bottom ornament, the view buttons show icons with their existing names and tooltips.

Built (M5, #306): `modernLayout` in `components/shell/modern/layout.ts` returns the page, the ornaments, the sidebar, the agent window and the docked Scene info in logical coordinates; the page is 780 px in Write, 1,120 px on the Board (and the timeline and pictures) and 1,000 px in the Codex; the sidebar (300 px) pushes; the agent window (400 px) and a docked Scene info (360 px) push above 1,280 px, stacked at the inline-end edge, and overlap as sheets at 1,280 px and below or when the page would drop below 480 px. Unit-tested at 960 to 1,920 px (`apps/desktop/test/modern-layout.test.ts`).

### 8.5 The binder tab bar and sidebar

The tab bar opens into the sidebar on a hover held for 140 ms, a click, Enter or Space, or Ctrl+Alt+F. A hover-open does not move focus; a click or key moves focus to the current row. The sidebar closes 420 ms after the pointer leaves, unless it is pinned or focus is inside it; Escape closes it and returns focus to the tab bar. **Keep open** (`aria-pressed`) pins it and the page moves over; the pin is a view preference in local storage (`caotang.modern.binderPinned`). Choosing a scene in an unpinned sidebar closes it on the editor, as the narrow drawer does today. The minimap is decorative (`aria-hidden`).

Built (M6, #307): closed, the sidebar is `inert`. Manuscript or Panels pressed again closes a sidebar it opened by press; after a hover-open a press takes it over and moves focus in. A tab chosen from elsewhere (Show in Findings, Ctrl+Shift+S) opens the sidebar on it through `ShellView.railRequest`, even when that tab is already current (#313). The pin is a small store (`sidebar-model.ts`) that `modernLayout` reads. The sidebar never opens by itself. The Binder tab holds Classic's binder with 44 px targets (#313).

The sidebar lifecycle is `modern.sidebar` in `sidebar-model.ts`: `closed` (with idle or pending hover intent), `opened-hover`, `opened-press`, `pinned` and `closing` (retaining the opening intent). `sidebarReducer` owns the legal transitions; React effects own the 140/420 ms timers and cancel them on phase changes or when the wide rail stops being drawn. A delayed close rechecks the live pointer and focus, and reentry restores the opening intent. A press takes over a hover-open even during its close delay; external requests and dialogs open deliberately. The nav retains `data-state="open|closed"`; the sidebar publishes the full phase as `data-panel-state`, so tests wait on the lifecycle rather than sleeping. The pin's stored key and values, focus destinations, materials and motion are unchanged. Its table is registered in [state-machines.md](state-machines.md).

Since #698 the sidebar's state lives above the components that draw it, in `sidebar-store.ts`: the machine's state, the tab bar's opener, the **Goals and sprint** disclosure, the focus requests and the agent log shown last. The shared tree's `nav` wears that state (its classes, `data-state`, `inert`), and the tree draws one `nav` for every shell, so a component's own state could not reach it. `binder-sidebar.tsx` gives the tree the wide rail (`modernWideRail`), the narrow drawer (`modernDrawerRail`) and the effects beside drawing (`BinderSidebarEffects`: the 140/420 ms timers, the requests from outside, the focus moves and the kept-words notice). A change made while the tree renders is applied at once and notified on the microtask, so React is never told to update a component that is still rendering. The sidebar starts afresh when Modern is drawn again or the window crosses 960 px, as a mount did, while the filter chord's last request is kept so a chord pressed while another layout was showing still opens it, and the Agent log shown last outlives the wide sidebar and the drawer taking turns (`e2e/navigation-finish.spec.ts`), as it did while the shell stayed mounted; only a shell drawn afresh forgets it.

More, New and the narrow Views menu share `useMenuPhase` and the registered `modern.menu` table (`closed`, `open`, `closing`). Their mounted menu roots publish `data-state`; closed menus unmount. Close completion belongs to an opening generation, so reopening during the shrink cannot be undone by the previous animation. `GlassPopover` retains its existing animation and focus policy; the shared phase does not coordinate separate popovers or change the narrow drawer/sheet lifecycle.

Stageshow polish (#360): the sidebar's head holds the four tabs as one segmented control (the kit's track and thumb, shared with the narrow drawer) and **Keep open** as an icon toggle (pin, `aria-label` and `title` "Keep open", `aria-pressed`) at its end. Tabs keep their full words and badge: when translated labels or enlarged type need more room, the segmented control wraps onto another row rather than truncating (#378). The bar's and the sidebar's glyphs come from `icons.tsx` at 20 px. In the panels, help and advanced controls are `More` disclosures (modern-controls.md): the binder's imports are one **Import…** menu beside **New document** and a folder icon button, its filters other than the text field are under **Filters** with a count of what is set, Findings' coverage line is behind "What the quick scan checks", and the trace's privacy note behind "Kept in this tab only". A finding, an activity entry and a trace row are rows on the panel, not cards.

Directional scroll cues (#380) are shared with Classic: long dialogs, the Settings body and its narrow section strip, and sidebar/drawer panels fade only at edges with more content in that direction. Resize, content changes and scrolling update the cues. Sticky bands use the surface's own ground without masking the scroller or clipping its menus and dialogs; no blur or motion is added. Reduced transparency, higher contrast and forced colors hide the decorative bands and retain native scrolling. The observer and its CSS load only when a dialog or a workspace first needs them, not on bare Home.

Panel states (#379) come from the shared features in both shells (ui-modules §0.3): each empty state has a named inline SVG and a next step; loading, failed code loads, review/save failures and Undo feedback have distinct state words and recovery. The 19 used Lucide definitions are copied at the existing 24-unit grid and 1.8 stroke, with ISC in the generated notices, not a new icon dependency: ten live in the shell's `icons.tsx`, and nine in the shell-neutral `panel-glyph.tsx` shared with the panels. The panels never import a Modern module while Classic is active.

### 8.6 Notices

Failed save channels use a short top-bar label, such as **Not saved: Documents**, **Not saved: Tasks** or **Not saved: Settings**, rather than the full recovery sentence. Classic keeps its full status line. The full, cause-specific instruction remains the label's hover text and accessible name, and activating the label by pointer, keyboard or touch opens Scene info on Progress, focused on the save guidance. Progress retains the appropriate backup action; a document conflict never offers a bundle as a copy of unsaved text. The live failure announcement does not depend on opening Progress.

The project title retains room for a recognizable name and New/More never shrink around their contents. A long translated label may ellipsize, but its complete failed-channel names and recovery remain available through the same disclosure. On narrow screens a failed-channel label stays visible on its own row below the title and actions; the page clears this row, including when document-mode controls add another row. Toolbar wrapping stays in the eager Modern stylesheet, so document-mode controls fit during the first resize before the lazy narrow panel chunk arrives. Existing Glass 2 materials, target sizes and motion remain unchanged. English, formal German and the pseudo-locale are checked at 1280, 1366 and 1440 px in both schemes, plus the narrow layout; the pinned German 1280 px failure captures cover this contract (#578).

Classic's status line becomes a toast capsule at the top centre with the same roles (`status`, or `alert` for an error), text, links and dismissal behavior. A later informational message cannot replace an error. A message with an action is never dismissed on a timer (WCAG 2.2.1). A failed save stays visible in the top bar, names the failed channels and retains the recovery paths above; the stale-tab notice stays a dialog.

Browser-storage and account-save notices reserve a row between the top bar and the page instead of floating over the document. The row fits the notices on wide and narrow screens, so the visible document title and the notice actions never overlap.

### 8.7 The review near the text

Optional polish inside M7: when a marked change has focus or the pointer, a small glass capsule with **Reject** and **Accept** appears beside it, calling the review bar's own handlers for the change in focus. The review bar stays the full control and the keyboard path.

Not built: the review bar is the control, on the page, with 44 px buttons (#313); the capsule beside a marked change waits for its own issue.

### 8.8 Focus mode

Focus mode hides the ornaments, the tab bar, a docked Scene info and the agent window, as far as the Writing setting **In focus mode, hide the binder and the inspector** says. A **Leave focus mode** capsule (44 px) stays at the top, so the button that left the mode is always there (ui-modules §1); moving the pointer to an edge or tabbing into the hidden ornaments brings them back until focus leaves. Ctrl+Shift+F leaves as today.

Built (#313): the ornaments, the tab bar (and a sidebar it opened), Scene info and the agent window fade (`--dur-2`, so not under reduced motion) and stay mounted with their state; the page keeps focus mode's room. They come back while the pointer is within 56 px of an edge of the window or over one of them, while keyboard focus is in one of them, and after a key pressed outside a text field, or Tab, F6 or Escape anywhere; typing in the text never brings them back. They fade 600 ms after none of that holds. The **Leave focus mode** capsule sits at the top inline-end corner whenever focus mode is on, whatever the Writing setting. The Escape that brings them back is focus mode's own: Scene info leaves that key alone, so the popover is there again with the chrome (§8.2), and answers the next one. Focus mode's code is a lazy chunk of its own (`focus-mode`).

### 8.9 The palette

**Search** and **Ctrl+K** (Cmd+K) open a modal palette of thick glass: a combobox over a grouped listbox (APG). Sources: scenes and folders by title and synopsis, matched by the binder filter's own text criterion so there is one search, not two; codex entries by name and alias, with the codex panel's collation; every shell action; the views, the sidebar tabs, Scene info, the agent; and each Settings section. Empty, it shows recent scenes and the common commands. The arrow keys move, Enter runs, Escape closes and returns focus. With no match, Enter opens the agent window with the text in the Intent box and **does not send it** (a send can spend the writer's money). The model is `app/palette-model.ts`, pure and shell-free; only Modern mounts it in this epic (D11).

Built (M9, #310): `app/palette-model.ts` and `Palette` (`components/shell/modern/palette.tsx`), opened by Ctrl/Cmd+K (`palette`, resolved only with `KeyContext.shell`) and `openPalette()` (`requests.ts`). Scenes match by the binder filter's text criterion (title, then synopsis); codex names by the codex collation at base strength (accent- and case-insensitive). Empty, it lists up to five recent scenes and the shell actions; with no match, one **Ask the agent: “…”** option puts the text in the Intent box, unsent.

### 8.10 The agent window

The header lets the lifecycle label wrap beside Stop and gives the resource-use line its own wrapping row. A writer can read the full usage and limit while a turn works or waits, without changing any agent behavior (#572).

In the window, and in the windowed desktop's home agent, the context block (pins, attached resources and the estimate) sits above the Intent box. The footer is anchored at its bottom edge there, so the box, Send and Goal hold their place while the estimate arrives, changes or goes; below the box it moved Send from under the pointer. The windowed desktop's in-project agent window lays the panel out from the top, so the block stays under the box. Where the block is above the box, the space under it clears the box's focus ring. When the composer shows request context, the conversation body reserves up to 6rem while the footer yields space, whether or not a disclosure in the block is open, so that the estimate is not cut short at 1280×900 or with the taller header of a longer language, and opening a disclosure does not move the box. In the windowed desktop's home agent the block gives way before the box or Send would leave a short window. Request-local context scrolls within its own bound of 30dvh or 16rem, whichever is smaller. While a goal is active, the conversation reserves up to 5.25rem so its approval stays readable; an interrupted goal can instead use that space for its recovery card. Both reservations are capped at 27dvh so the prompt controls can still fit in short windows. Opening the prompt preview or token accounting must not reduce the conversation to a clipped header; the 390px and 1280×900 checks retain at least three visible lines of a turn. Both disclosures start closed. Classic keeps its drawer arrangement, with the context block under the Intent box, where it moves neither the box nor Send, and shares the bounded context block.

**Ask** and **Ctrl+J** (Cmd+J) open and close it; it morphs out of whatever opened it (Ask, a finding's **Fix with agent**, an empty state's agent request, which all go through `runAgentIntent`). The page moves over and recedes slightly (`scale(.985)`, not under reduced motion). It is an `aside` named "Agent", non-modal; it hosts `AgentPanel` with `placement="window"`. Escape inside it keeps Classic's meaning first: with the Intent box empty and a turn running, Escape stops the turn (`agent-stop`, which acts only when the turn is stoppable). Otherwise Escape closes the window and focus returns to **Ask**. A turn keeps running while the window is closed, and **Ask** shows that it is working.

The Intent box accepts keys as the window opens. If `/` or `@` opens its list during the morph, the list follows the box until the window settles.

Built (M8, #309): the window is `AgentPanel placement="window"`, mounted while closed (`hidden`), so a running turn, its Intent draft and the panel's state survive a close, and the conversation keeps its place: at its newest end, or where the writer scrolled up to; the open state is the workspace's `agentOpen`, which Classic's drawer shares. Ctrl/Cmd+J (`agent-toggle`) is resolved only with `KeyContext.shell: 'modern'`. A draft's ghost bar and the review bar stay on the page (reached by the walk from the demo agent, #313).

### 8.11 Keyboard map

Modern adds two chords and nothing else. Both are resolved in `keymap.ts`, from a new `KeyContext.shell`, before the text-field rule, so they work while typing; both yield to an input method that is composing.

| Chord | Action | Why this chord |
|---|---|---|
| Ctrl+K (Cmd+K) | Open the palette (`palette`) | The convention for a command palette; no Caotang, editor or screenplay use; pages may take it from the browser |
| Ctrl+J (Cmd+J) | Toggle the agent window (`agent-toggle`) | Free in Caotang and the editor. Browsers show downloads on it; the M8 e2e checks in Chromium, Firefox and WebKit that the page receives it, and if one engine keeps it, Ask and the palette still reach the window (§18, Q3) |

Existing chords in Modern: Ctrl+N, Ctrl+Z, Ctrl+Enter, F2, Delete, the arrow and Alt+arrow keys, the corkboard keys and the Intent box keys are unchanged. Ctrl+Shift+F is focus mode (§8.8). Ctrl+Alt+F opens the sidebar on the filter. The screenplay's Ctrl+E, Ctrl+Shift+1–9 (Cmd+Alt+1–9) are unchanged; Ctrl+Shift+S (Cmd+Alt+S) opens the sidebar on the section and switches to Board, as Classic switches to the corkboard; Ctrl+Shift+Y (Cmd+Alt+Y) opens Scene info on the synopsis.

Escape, from the innermost: the input method; an open menu, list or combobox popup, or a disclosure that has the focus; the palette; a popover; the review capsule; the unpinned sidebar; the agent window (with the stop rule above). A key one of them has answered closes nothing else, so one Escape closes one thing.

Chords considered and not taken: Ctrl+B and Ctrl+I (bold and italic in the editor), Ctrl+E (the screenplay element menu; the concept had it for Compile), Ctrl+1–9 (browser tabs, not reliably available to a page), Cmd+Alt+1–9 (the screenplay chords on a Mac), Ctrl+Shift+I and Ctrl+Shift+J (developer tools), new Ctrl+Alt letters (AltGr on Windows layouts, decisions.md), F6 (browser focus cycling). Dedicated chords for Write, Board, Codex, the sidebar and Scene info wait for evidence that the palette is not enough (§18, Q4). A test runs every existing chord through `resolveKey` in both shells and fails on any change, and checks that the two new chords resolve to `null` in Classic.

## 9. Accessibility

### 9.1 Landmarks and order

One `main` (the page, named by the document's title); `nav` "Binder" (the tab bar and sidebar); the top ornament `role="toolbar"` "Scene"; `nav` "Views and tools" (the bottom ornament); `aside` "Agent"; Scene info `role="dialog"` "Scene info"; the palette a modal `dialog` "Search and commands". The DOM order is the visual reading order (top ornament, binder, page, bottom ornament, companion window) with no positive `tabindex`; a "Skip to the page" link is the first stop. The wallpaper and minimap are `aria-hidden`.

### 9.2 Focus

A two-tone ring (`--focus` outside, `--focus-halo` inside, 3 px, offset 2 px) that meets 3:1 against glass, scrim and paper in both schemes. Focus moves into a popover or window as it opens and back to its opener as it closes, unless the writer has already moved it (the narrow layout's rule). A modal (the palette, a dialog) makes the rest `inert`; popovers and the agent window do not.

### 9.3 Contrast on glass

A computed test, in the style of `theme-contrast.spec.ts`, composites each Modern text token over each surface it can sit on (the scrim and thick glass over the lightest and the darkest colour of the wallpaper in that scheme, the paper, the frost) and requires 4.5:1 for text, 3:1 for large text, icons, focus rings and control boundaries (WCAG 1.4.3, 1.4.11). axe cannot see through `backdrop-filter`, so this test, not axe, is the contrast gate on glass; axe still scans every Modern surface for everything else. The same pairs are checked in the reduced-transparency surfaces. The wallpaper colours are every colour of every built-in wallpaper of the scheme, so each built-in passes the gate in CI; a picture of the writer's own is measured in the browser against the same pairs (§5.3).

Beside the token test (`e2e/unit/modern-tokens.spec.ts`), the gate computes the same composite on the rendered DOM: each text element's colour over every background, gradient and material layer between it and the stage, then over each wallpaper colour and the paper (#313). Inside Scene info, `--warn` and `--danger` take glass-safe values (light #3f2e00 / #521c14, dark #f6e2ad / #fde2db); the top ornament's save state sits on the scrim in the glass ink (at least 5.5:1).

### 9.4 Preferences

`prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more` (thick glass and scrims at full opacity) and `forced-colors` are honoured from the system; **Reduce motion** (`data-motion='reduced'`, `caotang.modern.motion`) and **Reduce transparency** are also switches in Settings › Appearance, because not every system exposes them. Both switches say they apply to the Modern interface.

### 9.5 Size and count

Every control in Modern, including tree rows, menu items, tabs, chips that act and toast buttons, is at least 44 by 44 px; a checkbox or radio counts with its label; a link inside a sentence keeps its line. On the default Write screen, with nothing open and no notice, at most ten tab stops are reachable outside the page: the title capsule, **+ New**, **⋯**, the views (one radio group, one stop, its five radios visible), **Ask**, **Search**, and the tab bar's **Binder**, **Findings** and **Agent**, nine (the navigation redesign, #474, counts the radio group once; docs/decisions.md 2026-11-06). A notice adds its own buttons while it shows. Tests measure both (§15.3).

Built (#313): the editor's toolbar and footer, a draft's ghost bar and the review bar, Scene info's fields, the agent window's Mode and New task, the Board's New card and card sizes, the Codex's buttons, chips, search and entry view, a Board card's grip and rename, and the Binder tab's buttons, filter fields and a row's Collapse/Expand are 44 px; the gate measures every Modern surface and `GAPS` is empty.

### 9.6 Pointer and touch

The target minimum is a floor, not a replacement for an editor's own height. Source fields retain their writing-area minimum on coarse pointers at every width, including the screenplay Source field's 60vh in both shells; their transparent input and syntax layer keep matching typography and dimensions (#502).

Nothing is hover-only: the sidebar opens on click and key, the review capsule on focus, tooltips repeat an accessible name. Drag and drop keeps its keyboard equivalents.

### 9.7 Zoom and right-to-left

At 200% zoom a 1,440 px window is 720 CSS px wide and gets the narrow Modern layout (§13), with nothing clipped. Under a right-to-left interface the tab bar sits at the inline-start edge and the agent window at the inline-end edge by logical properties, morph directions read `--dir`, and Modern ships right-to-left as Preview under i18n.md D8.

## 10. Interface language

- Modern's words are plain English in the component source, as every Caotang string is until Lingui lands; they join the shell strings of #196 when that is cut, or a follow-up names them.
- Counts and dates go through `apps/desktop/src/i18n/locale.ts` (`formatCount` and its siblings), never `toLocaleString('en-US')` as the concept does. Writer content in labels (titles, names) goes through `<UserText>` / `isolate` once i18n.md §5.3 lands, and is plain text until then.
- Labels must survive German's 30 to 40% growth: ornaments drop words to icons by container query (§8.1), popovers and the sidebar wrap, nothing truncates mid-word.
- Shortcut labels come from `shortcutLabel` (Ctrl in labels today; layout- and platform-aware labels follow i18n.md §7.2).

## 11. Content Security Policy

The policy does not change. Modern stays inside it:

- Styles come from stylesheets in the bundle. Positions, sizes and the specular highlight's coordinates are set through the CSSOM (`element.style.setProperty`, React's `style` prop), which `style-src 'self'` does not govern; no `style` attribute is written into markup and no `<style>` element is created at run time, so no CSS-in-JS runtime. UI SDK's bundled behavior rules use its documented constructed-stylesheet path, selected by `<meta property="csp-nonce">` without a nonce. The development transform removes that static marker before Vite writes its one admitted dev-only nonce tag; an earlier empty duplicate must not shadow it and block Vite's styles. No production nonce, inline-style permission or policy exception is added.
- Motion is CSS transitions and the Web Animations API. No `eval`, no `new Function`, no WebAssembly, no worker beyond `worker-src 'self'`.
- Icons are inline SVG elements rendered by React; the wallpaper is a same-origin asset; there are no web fonts beyond the bundled ones and no remote image.
- Modern's e2e specs fail on any `securitypolicyviolation` event, as the existing CSP listener does.

## 12. Bundle budget

The retained-conflict and compact-capsule follow-up (#580/#578) measures 95,670 B raw for Modern's stylesheet and a 36,144 B gzip first-load premium over Classic after sharing row offsets, wrapping/truncation rules and existing control styles. It reuses Scene info rather than adding a disclosure system or dependency. The ceilings are 96,600 B CSS and 36,500 B gzip premium, each the measurement plus about 1%, under the owner's standing optimize-before-raising rule; the 70 kB Modern JS and Classic entry ceilings stay unchanged. Recovery controls, live guidance and focus cannot wait for an additional import.

Navigation completion (#476, #483) measured 35,050 B gzip over Classic for Modern's initial chunk and stylesheet; its owner-approved ceiling was 35,400 B (2026-11-08), superseded by the current ceiling above. Deduplicating sidebar opening, removing unused view/Scene info/New request channels and the unused codex handler, and keeping toolbar listeners stable avoids extra code and repeated setup. Loading the screenplay editor on demand reduces Classic's initial payload from 1,030.4 to 1,022.5 kB gzip and Modern's from 1,065.4 to 1,057.5 kB; its existing loading/error boundary covers the first open. An on-demand mode-outlet/style split instead measured 36,258 B because its import wiring outweighed the moved surface, so those controls use the simpler shared container. No dependency was added.

The sidebar/menu lifecycle conversion measured 35,508 B gzip over Classic after removing unused table pairings from the runtime bundle, replacing a table lookup with the menu's direct guards, dropping unnecessary callback memoization and avoiding a redundant close-facts object. Its ceiling was 35,900 B (that measurement plus about 1%), pinned in the same test. The reducers remain in the already-lazy Modern chunk because opening navigation cannot wait for another import; that conversion changed no dependency, stylesheet, material or motion.

The original M4 comparison used `main`'s then-current budget (`index` 1,565,000 B raw, first load 886,000 B gzip, all JS 6,265,000 B raw). Those baseline values are historical; `tools/check-bundle-size.mjs` holds the current enforced budgets. Each pull request measures and records its real numbers, as the gate requires.

| Piece | Where it loads | Budget |
|---|---|---|
| The boot switch (`resolveInterface`, the attribute, the lazy import trigger) and the Appearance radio | Entry (both shells) | at most +1.5 kB raw, +0.6 kB gzip to the first load |
| Shell actions (M2) | Entry | about neutral: it replaces the duplicated lists |
| `ClassicShell` (moved JSX) | Entry | neutral |
| Modern JS (`modernArrangement`, ornaments, sidebar, popovers, morph, palette, companion window, layout) | One lazy chunk, `modern-shell`, imported only when `data-shell='modern'`, started at boot beside the store's opening so it costs no extra wait behind the loading screen | target 60 kB raw / 18 kB gzip, cap 70 kB raw |
| Modern CSS (`tokens/modern.css`, `shell-modern.css`, `controls-modern.css` …) | The same chunk's stylesheet | cap 100.9 kB raw (#698, after optimization under the owner's standing rule; measurement below) |
| Wallpaper | One asset per built-in and scheme, referenced from Modern's CSS; only the chosen one loads | at most 40 kB per file |
| A Classic skin (later) | Its own lazy stylesheet | at most 6 kB raw each |

Changes to `tools/check-bundle-size.mjs` (M4): a cap map for named lazy chunks; a check that `modern-shell` is not among `initialFilesOf(index.html)`; a CSS section (the entry stylesheet may not grow beyond its measured size plus 1%, and Modern's CSS has its cap); and a reported "Modern first load" (the first load plus Modern's chunk and CSS, gzip), which must stay within 36.5 kB gzip of the Classic first load (#580/#578, under the owner's standing optimization rule; measurement above). Earlier allowances, including 33.23 kB at the Stageshow polish landing, are historical. `totalJs` rises once, by the measured size of the Modern chunk, in the pull request that adds it. A `modulepreload` for the Modern chunk is not used, because it would land in Classic's first load.

**Measured at M4 (#305)** (`node tools/check-bundle-size.mjs` on the production build): the first load is 1,020.2 kB gzip against main's 1,019.1 kB (+1.1 kB for the interface store, the shared shell frame, the Modern preferences and the Appearance switches; over this table's +0.6 kB target for the boot switch, inside the 1,030,000 B ceiling, which did not move). `index` is 1,193.6 kB raw, 359.1 kB gzip. `modern-shell` is 4.6 kB raw, 1.8 kB gzip (cap 70 kB raw), and its stylesheet 12.6 kB raw, 2.8 kB gzip (cap 30 kB raw); the entry stylesheet is 105.5 kB raw, unchanged. Each wallpaper is 3.3 kB (SVG, about 1.2 kB gzip; cap 40 kB). **Modern first load** is 1,024.8 kB gzip, 4.6 kB over Classic's (allowed 25 kB). All JS is 7,682.6 kB raw; `totalJs` rose once, from 7,748,000 to 7,753,000.

**Measured on the merge of #351 into #312** (narrow layout + focus mode, #312/#351; Classic unchanged): the narrow panels (`narrow-panels`, with `narrow-modern.css`) and focus mode (`focus-mode`, with `focus-modern.css`) are lazy chunks of their own; **Modern first load** is 25.4 kB gzip over Classic's, so its allowance rose once, from 25,000 to 25,900 B. All JS is 7,754.4 kB raw; `totalJs` rose from 7,753,000 to 7,755,000. Splitting the palette's dialog out as well was measured and not taken: it brought Modern first load to 22.8 kB over Classic's but re-split shared chunks, cost Classic's first load +0.9 kB gzip and all JS +4.8 kB raw.

**Measured at M12 (#313), the final build of the epic** (`node tools/check-bundle-size.mjs`, against feat/modern-interface at d1d4e437 before it): the first load is 1,025.6 kB gzip (1,025,641 B, −182 B; ceiling 1,030,000 B, not moved). All JS is 7,753.6 kB raw (7,753,593 B, −1,118 B, under the 7,755,000 B ceiling: the flip removed the two Preview paragraphs and the gate's branch). `modern-shell`'s stylesheet is 47.65 kB raw (47,650 B, +164 B for the ghost bar's and the review bar's 44 px buttons), 7.4 kB gzip (cap 50 kB); `narrow-panels`' is 5.9 kB and `focus-mode`'s 0.8 kB, both on use. **Modern first load** is 1,051.2 kB gzip, 25.6 kB (25,592 B, +21 B) over Classic's (allowed 25,900 B). The entry stylesheet is 105.5 kB raw, unchanged since M4. No cap moved at #313.

**Measured with the control kit (Stageshow polish, #357):** `modern-shell`'s stylesheet is 60.4 kB raw (60,375 B), 9.6 kB gzip, so its cap rose from 50,000 to 62,000 B; **Modern first load** is 28.0 kB gzip over Classic's, all of the growth CSS, so its allowance rose from 25,900 to 28,300 B. The first load (1,025.7 kB gzip) and all JS (7,754.0 kB raw) did not move; the entry stylesheet is 105.8 kB raw, inside its 1% margin.

**Measured at #698, the one workspace tree** (`node tools/check-bundle-size.mjs` on the production build, against main at 4eda567c1): `modern-shell`'s stylesheet is 83,970 B raw (13.7 kB gzip), 59 B over main's 83,911 B and inside its unchanged 98,300 B cap, so no cap moves. Nothing new ships to Modern: `binder-sidebar.css` (15,885 B, byte for byte main's) still rides in a shared chunk that `modern-shell` imports beside its own — `companion-actions`, where main had `narrow-ids` — which is where it loaded before the tree drew the rail. `modern-shell`'s JS is 62.7 kB raw (62,697 B; cap 70 kB; 1.5 kB of it is §8.2's Escape), with focus mode's mark in a `focus-reveal` chunk of 0.2 kB that it and the `focus-mode` chunk import. Modern's first load is 1,141.9 kB gzip, 33.7 kB over Classic's (main 1,137.7 kB, 30.4 kB over). Classic's first load is 1,108.2 kB gzip (main 1,107.3 kB, ceiling 1,131,000 B), the entry stylesheet 106.1 kB raw (main 105.9 kB) and all JS 11,639.7 kB raw over 306 files (main 11,634.7 kB over 307, ceiling 11,845,000 B).

**Measured at the Stageshow polish landing** (`node tools/check-bundle-size.mjs` on the production build of the M00 head): `modern-shell`'s stylesheet is 93.5 kB raw (93,531 B, 14.7 kB gzip) against the 94.5 kB cap, **Modern first load** is 32.9 kB gzip (32,907 B) over Classic's, inside the 33.23 kB allowance, and all JS is 7,757.7 kB raw (7,757,651 B), inside the 7,760,000 B ceiling. The owner kept all three caps at these numbers and asked for no trim of the stylesheet.

## 13. Narrow and mobile

Below 960 px (`NARROW_QUERY`), Modern has its own narrow layout, with the narrow layout's rules (ui-modules §1) unchanged in substance:

The top ornament fills its safe-area allocation. The wide layout's sidebar slide does not animate the narrow ornament's position when resizing into this layout. Its title capsule shrinks and ellipsizes without shortening its accessible name, reserving at least 44 px each for New and More even with a 200-character project name (#497). In the bottom bar, Write remains a Tab entry when a different view is selected; Space or Enter selects it and leaves focus on it. Desktop retains the chosen-view-only roving Tab entry (#498).

Between 960 and 1280 px, an open Binder gives the bottom ornament less room. The five view radios use the same icon, tooltip and accessible name as in the existing compact desktop bar. Ask and Search stack their words under their icons and leave the shortcut in the tooltip. No target shrinks below 44 px or into its neighbor (#505).

- The page fills the width with a small margin and a smaller radius. The top ornament becomes a compact capsule (title, **+** New, **⋯**); the bottom ornament becomes a tab bar (**Write**, **Binder**, **Views**, **Ask**, **Search**; #480) above the bottom safe area. **Views** names the view on the page when it is not Write and opens a menu of Board (desktop), Timeline, Codex and Pictures; **Binder** (`#narrow-toggle-rail`) opens the drawer.
- While the page has a browser-storage warning, the warning takes its own row below the top bar, in every view and at every width, even while hidden under a modal: the stage is a two-row grid while the banner is up, so no field a writer scrolls to is ever underneath it, the page takes the row below and keeps its own inline room (the geometry's, for the agent window and a docked Scene info), and the warning scrolls independently if the viewport is too short for all its text and actions. The row's room comes from the two participants' margins, never from the stage's padding, so the wallpaper, the ornaments and the binder bar stay where §6 puts them. Opening and closing the modal does not rebuild the layout (#647 for the empty editor, #735 for the Codex and every other view). The narrow layout sets only that row's offsets, from its own bars and safe areas.
- The binder is the drawer from the inline-start edge, Scene info is the bottom sheet (at most 80% of the height), and the agent window is a full-height sheet. At most one is open (`NarrowPanel` gains `'agent'`); while one is open the rest is `inert` behind a scrim; Close, a tap on the scrim, or Escape closes it, and focus returns to its button.
- What a phone leaves to a desktop says so in the same words (`DESKTOP_FEATURE_KEYS`): **Board** on a prose chapter shows "Open on desktop: the corkboard"; a storyboard, a dialogue graph, screenplay Pages, MCP & tools and the other export formats likewise. Nothing is hidden silently.
- Thick glass only, and less of it; `prefers-reduced-transparency` gives solid surfaces.
- Targets 44 px, `env(safe-area-inset-*)`, `100dvh`. Tested in `e2e/mobile-shell.spec.ts`'s Chromium projects at 375 and 768 px, emulation only, as today.

Built (M11, #312): below 960 px (`NARROW_QUERY`) the stage uses `100dvh` and the safe areas. The page is full-bleed with an 8 px margin between a top bar (the binder's button, `#narrow-toggle-rail`, at the inline-start end; the compact capsule, title and ⋯, centred) and the bottom tab bar (five equal tabs, icon over word, above the bottom safe area). The binder is a drawer from the inline-start edge, at most 360 px, with the sidebar's tabs; since #698 the drawer is the shared tree's `nav` (`modernDrawerRail`), kept out of the box model until the narrow chunk has loaded, while `components/shell/modern/narrow-panels.tsx` (still its own lazy chunk) holds the scrim, the one-panel-at-a-time rule, the `inert` marking and the focus rules. Scene info is a bottom sheet whose **Keep open** (#364) makes it a non-modal sheet of 45% of the height with no scrim, the page ending a gutter above it; the agent window is a full-height sheet. The viewport meta has `interactive-widget=resizes-content`, and on a short narrow touch screen (max-height 600 px, `pointer: coarse`) a focused field hides the tab bar and lowers the overlay band's foot to the safe area (narrow-modern.css). A coarse pointer gets the 44 px rule at every width and no keycaps (shell-modern.css); from 960 to 1,280 px an open unpinned sidebar takes its room like a pinned one, and the agent sheet stays in the overlay band (in a window under 641 px tall it takes the height instead). `NarrowPanel` gains `'agent'`, and `narrow-sync.ts` keeps the workspace's `openPanel`, `agentOpen` and Scene info's store to one open panel, the last opened winning. One scrim; the rest of the stage is `inert`. Tested in `e2e/modern-mobile-shell.spec.ts` at 390 by 844, 768 by 1024 and 720 by 450, and in the Modern gate and visual snapshots at 390 by 844.

On iOS Safari, which ignores `interactive-widget`, the narrow-only `useVisualKeyboard` hook observes `visualViewport.resize` and focus changes (#374). With a text field focused inside the stage, a coarse pointer, scale 1 and more than 150 px lost from the layout height, the tab bar hides and the page and overlay band end at the bottom safe area. Restored height or blur removes the mark. Small browser-chrome changes and pinch zoom do not count; leaving the narrow layout removes the listeners and mark. `e2e/modern-phone-layout.spec.ts` runs this path in WebKit at 390 by 844 by changing only the visual viewport, not the layout viewport; it also checks Import on the binder action row at 390 and 1,280 px and Timeline's phone label and hidden lens after #485.

On narrow coarse-pointer screens, the stage's native text-entry fields use 16 px text so iOS Safari does not zoom on focus and bypass that scale-1 keyboard detection. A mirrored source input and its highlight layer use the same 16 px metrics. The viewport meta never disables user zoom; an actual pinch still leaves the bar alone (#501 review F1).

## 14. Classic

Classic is the current shell and stays the contract of ui-modules.md, with three additions: Settings › Appearance › **Interface**; the shell-actions list behind its toolbar and More menu; and token names behind its literals. None changes a pixel or a behaviour outside Settings, which the snapshots prove (§15.4).

## 15. Testing

### 15.1 Unit (Vitest, and Playwright model specs in `e2e/unit/`)

`resolveInterface` over every combination of stored value, other keys, projects and settings record (the parity gate is gone since #313: a fresh profile resolves to Modern); the shell-actions list against the Classic toolbar and More menu; the one workspace tree: a live switch Classic → Modern → Classic keeps the same DOM nodes for the frame, the rail's tabpanel, the binder, its footer, the editor and `main` (`apps/desktop/test/shell-tree.test.tsx`); `resolveKey` in both shells for every chord; `modernLayout` geometry at 960, 1,100, 1,280, 1,440 and 1,920 px with each combination of sidebar, agent and info; the palette model's grouping, matching and empty state; token parity (every semantic token defined in Classic light, both Classic dark blocks, Modern light and Modern dark; Classic colour values unchanged).

### 15.2 Guards (repo tests)

No file outside `components/shell/` reads the shell; every selector in Modern's CSS starts with `:root[data-shell='modern']`; skin files hold only `:root` token blocks; Modern CSS uses logical properties; no `toLocaleString('en-US')` in Modern code; the Modern chunk is not in the first load.

### 15.3 End to end (functional)

A spec per region (ornaments and views, the sidebar and its pin, Scene info and its docking, the agent window and its Escape rule, the palette, notices, focus mode, the dialogs, Home); the live switch keeps an unsaved journal, a running turn and the editor's undo history; the reachability walk over `MODERN_HOMES`; the default-control count (§9.5) and the 44 px measure; a keyboard-only walk through the default screen; axe on every Modern surface in both schemes; the reduced-transparency and reduced-motion switches; the CSP listener. Firefox and WebKit run the functional Modern specs in their pull-request shards.

Built (M12, #313): `MODERN_HOMES` in `e2e/modern-homes.ts` lists every §7 row with the routes a writer takes to its home as plain steps; `e2e/unit/modern-homes.spec.ts` fails on a §7 row, a shell action or a `KeyAction` without a home, and on any route still pending (none is). `e2e/modern-reachability.spec.ts` walks every route in Modern, from a project built in Classic and switched live (the stale-tab notice from a second tab, a draft's Apply and Discard from the demo agent, the review bar from a draft marked for review), and fails on any CSP violation. `e2e/modern-gate.spec.ts` holds every Modern surface, light and dark, glass and solid, to axe (without contrast), the computed contrast of each text over its real layer stack down to every wallpaper colour and the paper, and the 44 px measure; then the default-control count, a keyboard-only walk, reduced motion (system and switch), the system's reduced transparency and the CSP listener. CI runs both specs in their own legs (`e2e (chromium, Modern gate)`, `e2e (firefox Modern gate)`, `e2e (webkit Modern gate)`). `e2e/interface.spec.ts` checks the defaults: a fresh profile starts in Modern; a theme key, or a project with nothing stored, stays Classic; and a live switch keeps the manuscript regions mounted (the same DOM nodes, read through a property on the window). Only the Chromium-only checks are skipped elsewhere: File System Access, the solid material and the emulated reduced transparency.

### 15.4 Visual snapshots (CI only)

Playwright `toHaveScreenshot` in a `visual` project, run only in CI in the pinned Linux Chromium image, because fonts and anti-aliasing differ between machines; locally it runs only with `CAOTANG_VISUAL=1` in the same image. Animations are disabled (`animations: 'disabled'`, reduced motion), the caret is hidden, and time-dependent text (save times, dates) is masked. Baselines are committed under `e2e/visual/__snapshots__/` and updated only by a `workflow_dispatch` job whose PNGs are reviewed in the pull request.

- **Classic lock-in (M1):** the projects screen, the workspace with the binder, an open scene, the inspector and the agent drawer, the corkboard, the Codex, Findings and Activity tabs, Settings › Appearance, the Export dialog and the narrow layout at 390 by 844, light and dark. Threshold: zero pixels. Taken before any token work, and unchanged by every pull request of this epic except where Settings › Appearance gains its new radio (re-baselined once, in M1).
- **Modern (M4 onwards):** 1,440 by 900, light and dark, glass and reduced transparency: Write, Board, Codex, Scene info, the sidebar open and pinned, the agent window, the palette, **⋯**, a toast, focus mode; and the narrow Modern layout at 390 by 844.
- **A capture taken after the window changes size waits for the layout it moved to.** Below 960 px Modern's panels and their stylesheet are a chunk of their own, fetched when the narrow layout first needs them (§13); until it arrives, the boundary around them draws "Loading the binder…" as a capsule at the foot of the page, over the tab bar. The narrow captures therefore wait for `modern-drawer`, the first thing the chunk renders, which enters the page in the same commit that takes the capsule away (#881).

## 16. Rollout

| Phase | Issue | What lands | Visible to writers |
|---|---|---|---|
| 0 | this spec | The contract | — |
| 1 | M1 #302 (built, #314) | The setting, `data-shell`, the default rule with the parity gate, the empty lazy Modern stylesheet, token groundwork, Classic snapshots, the Classic e2e pin | Settings › Appearance › Interface with Modern as "Preview" (until phase 6) |
| 2 | M2 #303 (built), M3 #304 (built, #331) | One shell-actions list; size, shape, density, elevation and motion tokens; the skin hook | Nothing |
| 3 | M4 #305 (built), M5 #306 (built) | The stage, wallpaper, page and materials with every fallback; ornaments, **⋯**, the Write / Board / Codex morph | Modern (Preview) is usable for writing |
| 4 | M6 #307 (built), M7 #308 (built), M8 #309 (built), M9 #310 (built) | The sidebar, Scene info, the agent window, the palette | Every surface reachable |
| 5 | M10 #311 (built), M11 #312 (built) | Dialogs, menus, Home and notices in glass; the narrow Modern layout | Modern complete on every width |
| 6 | M12 #313 (built) | The accessibility and reachability gate; focus mode, Show in Findings and the last 44 px controls; the user guide and changelog for both interfaces; the parity gate removed, so new users get Modern | New users start in Modern; Settings drops "(Preview)" |

Phases 2 and 3 overlapped once M1 merged; M6 to M9 ran in parallel after M5. Every phase is built.

## 17. Decisions

Recorded on 2026-10-31. **[owner]** lines are the owner's; the rest are delegated engineering calls inside them.

| # | Decision | Rejected alternative and why |
|---|---|---|
| D1 | **Modern is a second shell; Classic stays selectable** in Settings › Appearance › Interface. [owner] | Replacing the interface: long-time writers lose a layout they know, with no way back. |
| D2 | **Modern follows "Glass 2 · Spatial"**: one solid page on a wallpaper, glass ornaments, a tab bar that grows into a sidebar, Scene info for the inspector and status, view morphs, a companion agent window, ten controls or fewer, 44 px targets. [owner] | Concept B (Glass): a reskin of the same density, not see-through enough. |
| D3 | **New users default to Modern; anyone with a stored project, settings record or `caotang.*` key stays on Classic** until they switch, and the answer is stored at once. [owner] | Everyone to Modern: changes a working writer's screen without asking. A one-off prompt: a decision on the first screen a new writer sees. |
| D4 | **The new-user default waits for parity**: until M12 closes, new users get Classic and Modern is "Preview". (Met at #313: the gate is removed.) | Default at M1: a new writer would meet a half-built shell. |
| D5 | **One component tree**; shells arrange and wrap, never fork; feature components take container facts, never the shell. | Two trees: every feature built twice and drifting apart. |
| D6 | **Existing token names are kept** as Classic's semantic tokens; new tokens are added only where a literal stands. | Renaming to a new scheme: hundreds of edits for no visible gain and a riskier pixel lock. |
| D7 | **Modern overrides by a `:root[data-shell='modern']` prefix**, in a lazily loaded stylesheet; Classic's rules stay unscoped. | Cascade layers: the unlayered Classic sheets would outrank a layered Modern sheet, and layering Classic risks its pixels. |
| D8 | **The preference lives in local storage** (`caotang.interface`), applied before the first paint, like the theme. | `AppSettings`: read after the first paint, so the wrong shell would flash. |
| D9 | **Skins are token files for Classic only**, on their own axis, loaded lazily; only the hook is built now. [owner, scope] | Skins inside this epic: a second axis to test before the first exists. |
| D10 | **Two new chords only**, Ctrl/Cmd+K and Ctrl/Cmd+J; everything else through controls and the palette. | The concept's ⌘B, ⌘I, ⌘E, ⌘1–3: bold, italic, the screenplay element menu and browser tabs. |
| D11 | **Classic gains no new surface outside Settings** in this epic (no palette, no Modern notice). | Adding the palette to Classic: changes Classic's behaviour in an epic that promises it does not change. |
| D12 | **Visual snapshots run only in CI**, in a pinned image, with zero-pixel thresholds for Classic. | Local snapshots: font and anti-aliasing differences make every machine fail. |
| D13 | **Contrast on glass is computed** from tokens over the wallpaper's extremes, because axe cannot see through `backdrop-filter`. | Trusting axe: it would report a pass it cannot measure. |
| D14 | **No new features ride along**: what the concept showed and Caotang lacks waits for its own spec. | Building them here: the epic would never close, and each needs its own design. |

## 18. Open questions

| # | Question | Default until answered |
|---|---|---|
| Q1 | Should Classic users be told once that Modern exists (a single dismissible notice), or only through Settings and the changelog? | Settings and the changelog only (D11). |
| Q2 | Is the hover-open of the binder sidebar wanted, or only click and keys? | Hover after 140 ms, as in the concept. |
| Q3 | If a browser keeps Ctrl+J for its downloads, which fallback chord? | None; Ask and the palette reach the window. |
| Q4 | Dedicated chords for Write, Board, Codex, the sidebar and Scene info? | None until the palette is shown not to be enough. |
| Q5 | Board's Outline and Timeline modes from the concept: an outline view is unspecified, and the timeline view is its own milestone. Should the top ornament reserve the switch? | No switch until a second mode exists. |
| Q6 | A second wallpaper, or the writer's own picture through the picture registry? | One built-in wallpaper per scheme; superseded by #1091: six built-ins and a picture kept in this browser, not in the picture registry (§5.3). |
| Q7 | Should **Reduce motion** and **Reduce transparency** also apply to Classic (it has little of either)? | Modern only, and the help text says so. |
