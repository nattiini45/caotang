# Window manager

> Status: **in progress** (W-0 to W-4 and W-6 built; W-5's desktop built, its home chat waits on #1014; per-entry and per-folder windows built, #1011, §5.10), built phase by phase behind the Modern *Windows* toggle (epic #992; phases #985–#991). This document is the contract; §12 says which phase delivers what.
> Builds on: `modern-interface.md` (Modern shell, slots §6.1, geometry, companion window §7.4, a11y §9), `ui-modules.md` (Classic shell, keymap §2.5/§5.6), `state-machines.md` (`packages/machine`), `desktop.md` (desktop host), `tools/check-bundle-size.mjs`.

**Decided.** Windowing is a **toggle inside the Modern interface**, off by default; Classic, and Modern with the toggle off, stay as they are (W1). Opening from the binder puts documents into **tabs inside a document window**, and a tab can be dragged out into its own window (W3). The taskbar is fixed at the bottom (W2). The layout is saved in the app, per project and per device, never in the project folder (W4). Windows are in-app only for now; a pop-out to native windows may come later (W5). Ctrl+` cycles windows and F6 cycles regions (W6). There is one agent window per project plus the home agent, optionally always on top (W7). The home conversation stays separate when a project opens, with an option to bring a summary into the project (W8). At most six editors stay mounted; the least recently used minimised one unloads and reopens from disk, and an editor on screen always stays mounted (W9, amended in W-6). The same document is never open in two tabs or windows in the first version (W10).

## 0. What exists today

| Area | Today | Consequence for this epic |
|---|---|---|
| Shell state | `components/Workspace.tsx` holds state and handlers; `classicArrangement` and `modernArrangement` arrange the same `ShellRegions` on the one workspace tree (`components/shell/tree.tsx`) | The window manager is a **third arrangement of the same regions**, not a fork of feature logic (modern-interface G3). |
| Modern stage | `modernArrangement` = wallpaper stage + one floating page + the seven slots as chrome around the shared hosts; `StageGeometry` computes page width and the room the sidebar and companion take | The stage is already a "desktop". The page becomes one window among several; geometry becomes per-window rectangles. |
| Agent | Companion window (M8) inside a project; nothing exists without a project (`Home` is a projects list) | D3 needs the agent to mount without a `ProjectSession`. |
| One document at a time | The editor shows the selected binder node; the centre switches Write/Board/Timeline/Codex/Pictures as a radio | "Several chapters open side by side" needs **several editor instances**, which is the deepest change in the epic. |
| View prefs | Local storage keys like `caotang.modern.binderPinned`, `caotang.modern.sceneInfoDocked` | Layout persistence follows the same pattern (app-level, never in the project folder; see W4). |
| UI behaviour | `@ui-sdk/core` and `@ui-sdk/react` 0.1.0-beta.1 pinned; ships `resizable`, `toolbar`, `menu`, `tabs`, `toast`, `dialog`; **no window, no draggable frame, no taskbar** | Window frame, move and resize are built from `@ui-sdk/core` behaviours (skill path 2). Gap to report upstream. |
| Electron | `apps/desktop-shell`: one main `BrowserWindow` plus the account window; native menus and tray | The OS-in-app runs inside the single renderer window (W5). |
| State machines | `packages/machine` with typed transition tables and exhaustive checks | Window lifecycle goes there (§9), not XState. |
| Bundle | First-load gzip ceiling 1,127,000 B (the current cap in `check-bundle-size.mjs`) | The manager core must fit; every window body is a lazy chunk (§11). |

## 1. Goals and non-goals

**Goals**
- G1. Every surface the writer works in can be a **window**: moved, resized, minimised to a taskbar, restored, maximised, closed.
- G2. **Several documents open at once**, side by side, each its own editor with its own selection, undo history pointer and scroll.
- G3. **Snapping and tiling presets** (halves, thirds, 2×2, main + stack) so side-by-side is one gesture or one chord, not pixel work.
- G4. **Everything by keyboard**, every change announced; no window is reachable only by pointer.
- G5. The **agent exists without a project** (D3): the first window on the empty desktop, able to answer and help set up a project.
- G6. Layout **persists per project** and restores on reopen; the no-project desktop keeps its own layout.
- G7. **No big-bang rewrite**: Classic and Modern keep working; windowing arrives as a mode of Modern, view by view.
- G8. First load stays under 1,127,000 B gzip; window bodies load lazily.

**Non-goals**
- No multiple native OS windows in v1 (W5 decides later).
- No new feature content; windows host the existing components.
- No change to the project format, the bus, or the agent's permissions. The no-project agent gets **no project tools** (§7).
- No narrow (<960 px) windowing: narrow keeps §13 of modern-interface (one full-screen surface, a sheet switcher).

## 2. Vocabulary

- **Desktop**: the stage (Modern's wallpaper) that holds windows; one per app tab / Electron window.
- **Window**: a frame (title bar, controls, resize edges) around one **surface**.
- **Surface kind**: what a window shows. One registry, `WINDOW_KINDS`.
- **Taskbar**: the persistent bar listing every open window, plus Start.
- **Layout**: the set of windows with their rectangles, z-order, state and focus, serialised.
- **Preset**: a named arrangement that assigns rectangles to the open windows.

## 3. The window model

### 3.1 Surface kinds

| Kind | Key (identity) | Multi-instance | Needs a project | Body (existing component) |
|---|---|---|---|---|
| `document` | minted window id (`document:<n>`) holding an ordered tab list of binder node ids | yes, several document windows, each with tabs (W3) | yes | `EditorPane` (prose, screenplay, dialogue, comic via their views) |
| `board` | binder folder id or `root` | yes | yes | `Corkboard` / `StoryboardView` |
| `timeline` | — | no | yes | timeline view |
| `codex` | entry id or `list` | yes per entry | yes | `CodexPanel` / `CodexDetails` |
| `pictures` | — | no | yes | pictures view |
| `binder` | — | no | yes | `Binder` + footer |
| `inspector` | follows focused document, or pinned to a node | yes when pinned | yes | `Inspector` (Scene info content) |
| `findings` / `activity` / `trace` | — | no | yes | existing panels |
| `agent` | session id (`home` without a project) | yes (W7) | **no** | `AgentPanel` / companion content |
| `settings` | section | no | no | `Settings` |
| `projects` | — | no | no | `Home` |

Modal dialogs (Export, Recovery, confirm, …) are **not** windows; they stay modal over the whole desktop. Popovers and menus stay popovers anchored to their window.

### 3.2 Window record

```ts
type WindowId = string;                 // `\${kind}:\${key}`, stable, so reopening the same doc focuses its window
type WindowState = 'normal' | 'minimised' | 'maximised' | 'snapped';
interface DocTabs { tabs: NodeId[]; active: NodeId }   // kind 'document' only (W3); order = strip order
interface WindowRecord {
  id: WindowId; kind: SurfaceKind; key: string;
  rect: { x: number; y: number; w: number; h: number };   // CSS px, desktop-relative, logical (inline-start = x)
  restoreRect?: Rect;                     // the rect before maximise/snap, for restore
  state: WindowState; snap?: SnapZone;    // which zone when snapped
  z: number;                              // stacking order, higher on top
  minimisedFrom?: WindowState;            // restore target after minimise
  doc?: DocTabs;                          // document windows only (W3)
}
interface Layout { version: 1; windows: WindowRecord[]; focused?: WindowId; preset?: PresetId; taskbar: { pinned: SurfaceKind[] } }
```

The layout is **pure data** in a new package `packages/windows` (no DOM, no React): reducer, snapping, presets, clamping, serialisation, migration. The app renders it.

### 3.3 Rules
1. One window per id. A binder node is open in **at most one tab across all document windows** (W10): opening a node that is already open activates its tab and focuses (and restores) its window. Otherwise it opens as a **new tab in the focused document window** (else the most recently focused one; a new document window if none exists). Ctrl+Enter in the binder opens it in a new document window.
1a. Tabs (W3): `openTab`, `activateTab`, `closeTab`, `moveTab` (reorder), `detachTab` (drag out → new document window at the drop point, sized like its source), `attachTab` (drop on another window's strip → joins it at the drop index). Closing the last tab closes the window. Only the active tab mounts an editor.
2. Minimum size per kind (document 360×240, agent 320×320, others 280×200); a window never leaves the desktop entirely: at least 48 px of title bar stays reachable after any move or viewport resize (clamp on resize).
3. Closing the last `document` window does not close the project; the desktop shows the empty state with **Open a scene** and the binder.
4. Unsaved state is never per-window: saving stays the project's, so closing a window loses nothing.
5. The same document in two tabs or windows is **not** allowed in v1 (W10).

### 3.4 The model package (W-0)

`packages/windows` exports the types above, `reduceLayout(layout, action, { desktop })`, the geometry helpers and the saved form:

- **Actions**: `open` (any kind but `document`; a second open focuses), `openDocument` (rule 1, `newWindow` for Ctrl+Enter), `activateTab`, `closeTab`, `moveTab`, `detachTab` (with a drop rect, or offset 32 px from its source for the keyboard path; a window's only tab moves the window instead), `attachTab`, `removeNodes` (deleted scenes), `focus`, `cycle`, `close`, `minimise`, `restore`, `maximise`, `toggleMaximise`, `snap`, `move`, `resize`, `alwaysOnTop` (agent windows only), `preset` and `viewport` (refit after the desktop changed size). An action that changes nothing returns the identical layout, so the app skips the save.
- **Order**: `windows` stays in open order (the DOM order); `z` is renumbered 1..n after every action, always-on-top windows above the rest. Focus after a close or minimise goes to the topmost visible window, or to nothing (the taskbar).
- **Zones** are logical: `start-half`, `end-half`, `start-third`, `middle-third`, `end-third`, the four quarters `top-start` … `bottom-end`, and `start-main` / `end-side` (65 % / 35 %, used by *Write + agent* and *Write + reference*). Rects are whole pixels and adjacent zones share their edge exactly. `toPhysical` mirrors a logical rect for a right-to-left desktop; `zoneAt` maps a physical pointer position to the zone it offers; `snapToEdges` snaps a dragged rect within 12 px. An action that repeats what a window already has (maximise a maximised window, snap to its own zone, move or resize to its own rect, a viewport of the same size) returns the identical layout too (#997).
- **Presets** pick documents first, most recently raised first, topped up with other windows; minimised windows they pick are restored. *Three columns* falls back to *Side by side* below 1,280 px or with fewer than three windows. A preset on a desktop it cannot arrange changes nothing.
- **Mounted editors**: `mountedDocuments(layout)` returns the document windows that keep their editor (rule W9): every visible one, then minimised ones from the most recently raised, up to the cap in all. The cap never unloads an editor on screen (#997).
- **Document window ids** are never handed out twice: `documentSeq` (saved with the layout) holds the highest number minted, so a closed window's id stays retired and a late load for it can never land in a newer window (#997).
- **Saved form**: `serialiseLayout` / `parseLayout` / `migrateLayout`. Parsing refuses (returns `null`) bad JSON, an unknown version, a malformed window, a repeated id or a document in two tabs, and drops an unknown focus, preset or pinned kind.
- **Lifecycle**: the per-window table `windows.window` (§9), registered in `state-machines.md`.

## 4. Taskbar

- Position: bottom edge by default (W2), full width, thick glass, 48 px. Replaces Modern's bottom ornament when windowing is on; Write/Board/Timeline/Codex/Pictures become **Start** entries that open or focus those windows.
- Contents, inline-start to end: **Start** (opens the launcher: views, recent documents, Projects, Settings, Agent; search field = palette), one **button per window** grouped by kind (documents grouped under a counter when more than 6), then the tray: save state, today's target ring, findings dot, the agent's busy indicator, clock off by default.
- A window button shows the kind icon and the title; `aria-pressed` = the window is focused and not minimised. Click: focus; click on the focused one: minimise; middle-click or its menu: close. Context menu: Restore, Minimise, Maximise, Snap left/right, Close, Close others.
- Hover (or focus) shows a live title tooltip; no live thumbnails in v1 (cost).
- ARIA: `role="toolbar"` named "Windows" (UI SDK `toolbar`, roving focus with arrows); Start is a UI SDK `menu` trigger.

## 5. Window frame and interactions

### 5.1 Frame
Title bar (kind icon, title, document status dot, controls **Minimise**, **Maximise/Restore**, **Close**), body, 8 resize handles (edges 6 px, corners 12 px, outside the visible border so text is not covered). Focused window: stronger material and shadow; others dim slightly (not below 3:1 for controls). The title bar is the drag handle; double-click toggles maximise.

### 5.2 Move and resize
- Pointer: pointer events with capture; position via CSS custom properties written through the CSSOM (CSP forbids `style` attributes in markup, modern-interface §11); `transform` during drag, commit to `rect` on drop (one layout write per gesture, not per frame).
- Snapping while dragging: to desktop edges and to other windows' edges within 12 px; to **zones** when the pointer reaches an edge: left/right half, top = maximise, corners = quarters. A translucent preview shows the target before release. **Shift** while dragging disables snapping.
- Snapped neighbours share an edge: dragging the shared edge resizes both (UI SDK `resizable` handle semantics for the shared divider).
- Right-to-left: zones mirror (inline-start half is on the right).
- Reduced motion: no animated snap or minimise; windows jump.

### 5.3 Minimise, restore, maximise, close
- Minimise animates into its taskbar button (unless reduced motion), the window is removed from the tab order (`inert`, `hidden`), and focus goes to the next window in z-order (or the taskbar if none).
- Restore returns to the previous state and rect and brings it to the top.
- Maximise fills the desktop minus the taskbar; it is also **focus mode**'s base (Ctrl+Shift+F maximises the focused document and hides the taskbar).
- Close unmounts the body; its chunk stays cached.

### 5.4 Focus and z-order
- Pointer-down anywhere in a window raises and focuses it (z = max + 1; z values renormalised to 1..n on save).
- The **focused window** is the target of window commands and chords; the focused **document** window is the target of document commands (undo goes through the bus as today; the inspector follows it).
- DOM order = z-order is **not** used; DOM order is stable (by open order) so screen readers do not see content jump. Visual stacking uses `z-index`.
- **Always on top** only for the agent window (optional, W7).

### 5.5 Presets (side by side)
| Preset | Arrangement |
|---|---|
| **Side by side** | two most recent documents, halves |
| **Three columns** | three documents, thirds |
| **Grid** | up to four windows, 2×2 |
| **Write + agent** | focused document ~65 %, agent ~35 % |
| **Write + reference** | document 60 %, codex or second document 40 %, inspector docked |
| **Cascade** | all normal windows offset 32 px |
| **Single** | maximise focused, minimise the rest |

Presets reachable from Start › Arrange, the palette, and chords. A preset assigns `snapped` rects; any manual move leaves the preset (`preset` cleared). Presets compute from available width: below 1,280 px Three columns falls back to Side by side.

### 5.6 As built in W-3

- Every document window shows a tab strip (UI SDK `tabs`, `components/shell/windows/tab-strip.tsx`) and mounts **its own editor** for its active tab: `ShellRegions.editorFor(docId, visible)` builds an `EditorPane` per window. Only the windowed desktop calls it; Classic and Modern's page keep showing `regions.editor`, so they are unchanged. Each editor lives under its own window for the window's life and is hidden, never moved, while the window is minimised; a minimised window counts as not on screen through `PageShown`, so the agent never reads a hidden draft.
- A document chosen anywhere (a binder row, Search, New) opens through `openInto` (`packages/windows/src/tabs.ts`): rule 1, and the first arrangement's **Page** tab is a placeholder that gives way to the first document opened into its window, so a fresh project still opens on one page. Ctrl+Enter on a binder row opens the row's document in a new document window. A tab's activation also makes its document the open one, so Scene info and the views follow the tab.
- The views (Board, Timeline, Codex, Pictures and a media node's own view) show in the document window that holds the open document, else the most recently raised one, until W-4 gives them windows. A media node's tab in another window offers **Show** instead. (Superseded in W-4, §5.7: Board, Timeline, Codex and Pictures are windows of their own; a media node's view stays in its document window.)
- Pointer: a tab dragged past 6 px follows the pointer; let go on a strip, it reorders (`moveTab`) or joins that window at the index `tabDropIndex` reads from the tabs' centres (`attachTab`); let go anywhere else, it opens a window of its own at the drop point, sized like its source (`detachTab` with a rect). Middle-click or Delete closes a tab; the close mark inside the tab is pointer-only (a button inside a `tab` is not allowed), and the strip's context menu (right-click, Shift+F10 or the context key) has **Move to new window** and **Close tab**.
- Keys (`app/window-keys.ts`): Ctrl+Alt+PageDown / PageUp, Ctrl+Alt+N, Ctrl+Alt+1..4 for *Side by side*, *Three columns*, *Grid* and *Write + agent* (which opens the agent first when it is closed). The window menu lists the same four arrangements and **Move tab to new window**; each arrangement is announced with the windows it placed. The palette entries for window actions arrive with Start in W-4 (built, §5.7).
- The mounted-editor cap (W9) is `mountedDocuments`: a minimised document window past it shows a line instead of its editor (`data-editor="unloaded"`) and reopens the scene from disk on restore. A reopened editor starts at the top; its undo history comes back from the history journal as before. (Superseded in W-6, §5.9: the caret or selection comes back when a closed or unloaded document reopens in the same tab.)
- Closing a document window unmounts its editor (§5.3); W-1's hidden keep-alive container is gone, so an editor no longer remounts by moving between two parents (#998). Words are saved as they are typed (rule 4).
- The taskbar has a button per document window, titled by its active tab. A scene deleted from the project closes its tab (`removeNodes`), and a restored layout drops tabs whose scene is gone (W-2).

### 5.7 As built in W-4

- **Kinds.** `components/shell/windows/surfaces.ts` lists the kinds the desktop opens, in Start's order: `document`, `board`, `timeline`, `codex`, `pictures`, `binder`, `inspector`, `findings`, `activity`, `trace`, `agent`. Each kind but `document` is one window, `<kind>:main`; a second open focuses it and restores it from minimised (§3.3 rule 1). Each body is the region `Workspace` already builds (`corkboard`, `timeline`, `codex`, `pictures`, `findings`, `activity`, `trace`), inside a loading boundary. The document windows show only the editor, or a media node's own view in the window that holds the open document; that window also carries the media view's mode switch (Script / Source, Graph / Ink), which Modern puts in its top ornament. The Board window shows the corkboard's own card size for the same reason.
- **Per-entry and per-folder windows** (`codex:<entry>`, `board:<folder>`) are not built: the workspace builds one `CodexPanel` and one `Corkboard`, and a window never re-implements a feature (modern-interface §4.3). A codex entry or a folder opens in the one window, which follows the workspace's selection. (Superseded by #1011, §5.10: the one window still follows the selection, and its menu pins what it shows in a window of its own.)
- **Settings and Projects** are not windows yet. Settings is a modal dialog (§3.1: modals stay modal), and Projects is the projects screen, which becomes a window with the no-project desktop (W-5, §7; built, §5.8). Start lists both and runs the shell action, as **⋯** did.
- **Requests from elsewhere.** A sidebar tab or a view asked for outside the desktop (a codex mention, **Show in Findings**, **Open in timeline**, the picture board) opens its window, and the workspace's view state goes back to the page, so the next request is a change again. Each request is handled on its own, so a tab asked for later is never pushed back by the timeline. The timeline stays chosen while its window is open, because leaving it can ask about waiting timeline changes; closing the Timeline window leaves it, so the next request opens the window again. A folder chosen in the binder brings an open Board window forward on its cards and never opens one over the page. Scene info's requests (`requestInspector`: the palette's **Scene info**, the binder's **Edit synopsis**, Ctrl+Shift+Y) open the Scene info window before the route focuses `#inspector-synopsis` (#998).
- **Start** is a UI SDK `menu` before the taskbar's toolbar: **Open** (every kind, the document window named **Write**), **Arrange** (the four arrangements of W-3), then **Search…**, **Projects** and **Settings**. The taskbar keeps its four pinned buttons and adds a button for every other open window, in Start's order. A button's context menu (right-click, Shift+F10 or the context key; UI SDK `menu` with its context trigger) has Restore, Minimise, Maximise, Snap to the start or end half, Close and **Close the others**; a closed pinned window's button has **Open**.
- **Palette.** The desktop draws Modern's palette slot itself, with `ShellRegions.windows` set: the palette lists the window commands under **Windows** when a query finds them (never in the empty palette): **`<name>` window** for each kind, the four arrangements, Next and Previous window, and Minimise, Maximise and Close the window in front. A view or a sidebar tab chosen in that palette opens its window instead of changing the page.
- **Persistence.** `pruneLayout` keeps every kind above under its own id (`keepsWindow`), so a reload brings the new windows back where they were.
- **Reachability.** MODERN_HOMES has a windowed column, `WINDOWED_ROUTES` in `e2e/modern-homes.ts`; `e2e/modern-reachability.spec.ts` walks it with Windows on, and `e2e/unit/modern-homes.spec.ts` requires a column for every home. Homes that only exist below 960 px, or without a project, walk their Modern routes, since windowing does not apply there.

### 5.8 As built in W-5

- **The no-project desktop.** With Modern's Windows switch on in a wide window and no project open, `App` hands the projects screen to `components/shell/no-project.tsx`, which loads the `home-desktop` chunk (`components/shell/windows/home-desktop.tsx`) and draws `Home` itself in the **Projects** window (`projects:main`), beside the home **Agent** window (`agent:home`). Classic, Modern with the switch off and a window under 960 px show the projects screen exactly as before. The first arrangement (`home-surfaces.ts`, `initialHomeLayout`) puts Projects at the inline start and the agent at the end, Projects in front.
- **Start and the taskbar.** Start (UI SDK `menu`) lists **Open** (Projects, Agent) and **Settings**, which opens the Settings dialog over the desktop (§3.1: modals stay modal). The taskbar (UI SDK `toolbar` "Windows") always has a button for Projects and for the agent; it opens a closed window, brings one forward, and minimises the one in front. The no-project desktop has no palette, no taskbar context menu and no arrangement but *Side by side*: those act on a project. With every window closed it offers **Open Projects**.
- **One frame for both desktops.** The window frame, the snap preview, Start and the taskbar are in `window-frame.tsx`, and the layout's state, restore, save, focus, window actions, the pointer and keyboard move and size, and the window menu and chords are in `use-window-desktop.ts`; both desktops draw and run on them, so a window behaves the same with or without a project. The chords of §6.1 that act on a window work on both.
- **The home agent waits for a home session.** The agent's controller, its panel and its tools need a `ProjectSession` (`app/agent-registry.ts`), and a home session with setup tools and help retrieval (§7) is harness work, tracked in #1014. Until it lands, `agent:home` says that the agent works inside a project for now and offers **Create a project** (the Projects window in front, the cursor in its project name) and **Open Projects**. No project tool is reachable from it, because it has no agent at all.
- **One agent window per project (W7).** Inside a project the agent is `agent:main` on that project's desktop, which mounts the project's own `AgentPanel`; the desktop is keyed by project id, so each project has its own agent window and layout. Leaving a project (Start › Projects) brings the no-project desktop back as it was left.
- **Persistence.** The no-project layout is one record on this device under `windows.layout.home` (`layout-store.ts`, `HOME`), a key no project id can take, never in a project. `restoreHomeLayout` keeps only `projects:main` and `agent:home` (`keepsHomeWindow`), scales to the desktop it meets, and counts what it dropped for the same notice as §8. It publishes `data-layout-save` and `data-desktop="home"`.

### 5.9 As built in W-6

- **Flat material behind (§11).** A window that is not in front sets every material token to the opaque surface reduced transparency uses (`--mat-*-bg` solid, every blur 0, no rim or glow) and turns `backdrop-filter` off for everything inside it, so only the window in front and the taskbar blur. Measured in headless WebKit on a software renderer, the desktop drew 1 to 3 frames a second with blur on anywhere and 42 to 60 with it off: the taskbar's own blur, which this spec keeps, is still enough to slow it there, so `e2e/windows/views.spec.ts` keeps reaching Start by keyboard in WebKit.
- **Motion (§5.3).** Minimise shrinks the window into its taskbar button and fades it (`minimiseMotion`, `window-frame.tsx`) over `--dur-2`; the layout changes at once, so focus and the next chord act on it, and `data-minimising` keeps the hidden frame painted until the motion ends. Reduced motion (the system's or the Appearance switch) sets `--dur-2` to 0, and the window hides at once. A window restored before the motion ends cancels it and shows at once. Restore, snap and maximise jump, as before.
- **Caret (#998).** The windowed desktop asks each document window's editor to keep its caret (`EditorPane` `keepsCaret`): when the editor unmounts (its window closed, or unloaded past the cap) the caret or selection is kept for this tab only, never saved, and put back with `revealRange` once the reopened editor holds the store's text. A selected inline picture is kept as a node selection (`KeptCaret.node`), and `revealRange` selects that picture again with a `NodeSelection` rather than text over it (#1019). The editor reports a collapsed caret through `getCaret`, and a selection made from its end as `backward`, so the active end comes back where it was. A closing window hands focus to its own close button, and the browser answers that by collapsing the DOM selection to a bare caret, so the pane keeps the last range the writer made and hands that to `revealRange` rather than a bare caret read at teardown (#1039). `revealRange` writes the range into the browser's own selection too when the editor does not hold focus yet, because ProseMirror only writes the DOM for an editor that owns the selection; without it the browser's old caret stays and the writer's next keystroke extends that instead. Classic and Modern's page open as before.
- **First arrangement at 960 px (#998).** The page never reaches under the windows at the end (the agent, Scene info): where the desktop is too narrow for the binder, a 360 px page and the agent side by side, the page keeps its width and moves over the binder instead (`initialLayout`, `surfaces.ts`).
- **Lone tab (#997).** Ctrl+Alt+N or **Move to new window** on a window's only tab moves that window 32 px, as §3.4 says, and announces "moved".
- **Native Window menu (§10).** In the desktop app the Window menu lists **Window menu** (Alt+Space off macOS), the four arrangements and every in-app window as radio items, the one in front checked, so choosing it again keeps it checked (desktop.md §Native menus). The no-project desktop does not publish its windows yet.
- **Tab strip and taskbar (Impeccable pass).** Window buttons and Start are 44 px like every Modern control; an open window's button carries a short bar under its title, the window in front a longer accent bar on the accent tint, a closed one none, and the taskbar's muted words use the ink so they keep 4.5:1 over thick glass on the bright wallpaper. The focus ring is drawn inside the button, because the scrolling toolbar clipped one drawn outside. The selected tab joins the page below it and carries a straight accent bar along its top; a tab's close mark shows on the hovered and the selected tab, and always on a touch screen.
- **The switch's default.** Windows stays off by default (W1): Modern with the switch off is the interface the guide and the reachability tests describe first, and the windowed desktop has no agent tools through `createAgent` yet.
- **Visual baselines.** `e2e/visual/windows.spec.ts` takes the no-project desktop, one document window, side by side, three columns, a grid and a minimised window, light and dark, side by side right to left, and reduced transparency. Snap preview and focus mode are not taken yet.

### 5.10 As built: windows per codex entry and per board folder (#1011)

- **Two kinds of window.** `codex:main` and `board:main` stay the windows that follow the workspace's selection (§5.7), so a mention chip, a folder chosen in the binder and Start keep working as before. Beside them, `codex:<entry>` and `board:<folder>` are pinned to one codex entry or one folder (§3.1's keys). One window per id (§3.3 rule 1): opening a pinned window again focuses it and restores it from minimised.
- **Where they open.** The window menu of `codex:main` (while it shows an entry) and of `board:main` has **Open in a window of its own**, which opens what that window shows now, 32 px from it, and announces "`<name>` opened in a window of its own" or "`<name>` focused". Start and the palette list kinds, not entries or folders, so they gain nothing: a pinned window is reached from the window that follows, by pointer and by keyboard (Ctrl+Alt+Space), and from its taskbar button.
- **No re-implementation (modern-interface §4.3).** A pinned window's body is another instance of the same component: `ShellRegions.codexFor(entryId, serial)` builds a `CodexPanel` with its existing `focus` request, and `ShellRegions.corkboardFor(folderId)` a `Corkboard` with its new optional `folderId` (without it the board follows `session.view.corkboardScope`, as before). `ShellRegions.following` tells the desktop what the following windows show: `CodexPanel`'s new optional `onShow` reports its entry, and the board's scope is the session's. The codex's Name and Description fields take their ids from `useId`, so two codex windows never share an id. Classic and Modern's page never call `codexFor` or `corkboardFor`, so they are unchanged. A pinned codex window can still go back to the list and open another entry, as the codex does; choosing **Open in a window of its own** again shows each pinned codex window's entry again.
- **Titles and the taskbar.** A pinned window is titled with its entry's name or its folder's title. The taskbar lists it after the window of its kind, in open order (`taskbarOrder`); its frame carries `data-window=<id>`.
- **Pruning.** `keepsWindow(w, exists)` keeps a pinned window on restore only while its entry or folder exists (`surfaces.ts`), so a reload drops one whose entry or folder is gone, with §8's notice. A pinned window whose entry or folder goes while the desktop is open (deleted, or taken back by undo) closes (`goneWindows`).

## 6. Keyboard and accessibility

### 6.1 Chords (proposal; browser-safe, see modern-interface §7.7)
| Action | Chord |
|---|---|
| Next / previous window (next sends the front window to the back, so repeated presses reach every window; previous brings the back one forward; with an overlay list) | **Ctrl+`** / **Ctrl+Shift+`** (Alt+Tab belongs to the OS) — W6 |
| Focus the taskbar | **F6** reaches it as a region; a dedicated chord only if one is free in `keymap.ts` |
| Cycle regions (taskbar → focused window → next window) | **F6** / **Shift+F6** |
| Window menu (move, size, snap, minimise, maximise, close) | **Alt+Space** in Electron; **Ctrl+Alt+Space** in the browser |
| Snap focused window left/right/maximise/restore | **Ctrl+Alt+←/→/↑/↓** |
| Minimise focused | **Ctrl+Alt+M** |
| Close focused window | **Ctrl+Alt+W** (Ctrl+W closes the browser tab, never intercepted) |
| Apply preset | palette, or **Ctrl+Alt+1..4** |
| Open the document under the binder cursor | **Enter** opens it as a tab in the focused document window; **Ctrl+Enter** in a new document window (W3) |
| Next / previous tab in the focused document window | **Ctrl+Alt+PageDown / PageUp** (Ctrl+PageDown belongs to the browser) |
| Move the active tab to its own window (keyboard path for drag-out) | tab context menu › *Move to new window*, or **Ctrl+Alt+N** |

The binder row's Ctrl+Enter follows the app-wide held-open-chord rule in [ui-modules.md](ui-modules.md) §2.5. Every chord lives in `keymap.ts` and the guide's Keyboard table (EN/DE), and the palette lists every window action by name.

### 6.2 Keyboard move/resize
Window menu › **Move** or **Size** enters a mode: arrows move/resize by 16 px (Shift: 1 px), Enter commits, Escape reverts. A visually hidden live text reports position and size ("Chapter 3, 640 by 480, left half").

### 6.2a As built in W-1

- The switch is `caotang.modern.windows` (`app/windows-preference.ts`), a checkbox under Settings › Appearance › Modern interface. `modernArrangement` returns the `WindowedDesktop` as its `windowed` arrangement instead of the shared rail and centre when it is on and the window is not narrow; while it is set the shared hosts are not drawn, so no region is mounted twice.
- W-1's desktop has four windows: `binder:main`, `document:1` (the page: the centre views exactly as Modern's page shows them), `inspector:main` and `agent:main`. The first arrangement is the binder at the inline start, the page beside it, and the agent at the end when it is open. The agent window follows the workspace's agent toggle both ways (Ctrl+J, its own Close, the taskbar).
- The taskbar (UI SDK `toolbar` "Windows") has one button per W-1 window in that order, `aria-pressed` for the window in front, `data-state` `open`/`minimised`/`closed`; a closed window's button opens it. The save state sits at its end. Start, the launcher and the context menu arrive with W-4 (built, §5.7).
- The window menu is a UI SDK `menu` behind the button at the start of each title bar; Ctrl+Alt+Space presses the focused window's. **Move** and **Size** enter the keyboard mode of §6.2; while it is on, the desktop takes every key first.
- Until Start arrives (W-4), the views (Write, Board, Timeline, Codex, Pictures) are reached through Search (Ctrl+K), which the desktop keeps mounted; the page window shows the chosen view. (Superseded in W-4, §5.7: each view is a window, reached from Start and Search.)
- Closing the page window keeps the editor mounted, hidden, so its undo history and caret survive, and the empty desktop offers **Open the page**. (Superseded in W-3, §5.6: a closed document window unmounts its editor.)
- Notices take their own row above the desktop, so a banner never covers a title bar.
- Restoring a maximised window that was snapped returns it to its zone; restoring again returns it to the rect it had before the snap.
- Not yet: the agent tools (`window.list`, `window.focus`, `window.arrange`) through `createAgent`. Minimise's motion arrived with W-6 (§5.9); the taskbar tooltip did not, because each button already shows the whole title.

### 6.3 Semantics
- Each window: `role="region"` (not `dialog`: windows are non-modal and many) named by its title via `aria-labelledby`; `aria-roledescription="window"`. Minimised windows are `hidden`.
- The taskbar: `toolbar` "Windows"; Start: `menu`.
- One polite live region on the desktop announces: opened, closed, minimised, restored, maximised, snapped ("Chapter 3 snapped to the left half"), preset applied ("Side by side: Chapter 3 and Chapter 4"). Debounced so a preset announces once.
- Focus is never lost: closing or minimising moves focus to the next window's last focused element (each window remembers its own last focus).
- Forced colours: frame borders use `CanvasText`; focus indicated with a 2 px `Highlight` outline.
- Behaviour comes from `@ui-sdk/core` (focus scope, roving focus, dismissal, drag primitives). The frame and taskbar are a new composed component built per the ui-sdk skill path 2, with its agent tools (`window.list`, `window.focus`, `window.arrange`) through `createAgent` so the in-app agent and tests can drive layout by name.

## 7. The agent without a project (D3)

- On first run and whenever no project is open, the desktop shows the **agent window** (`agent:home`) and the **Projects** window side by side (Home becomes a window, not a page).
- Without a project the agent has: chat with the configured provider, the app's help/guide knowledge (the user guide bundled as retrieval text), and **setup tools** that go through existing app commands, each with an approval card: open provider settings, test a provider, create a project (title, template, location), open/import a file (runs the existing import preview). It has **no project tools**, no codex, no bus access, no file reads outside what the writer picks.
- If no provider is configured, the agent window shows the existing `ProviderSetup` inline and the demo provider (`demo`) answers from canned help, so the window is never empty or broken.
- When a project opens, the home session becomes read-only history; a new project session starts in that project. Whether the home conversation carries over is W8.
- Its history persists in the app DB (`app-db.ts`), not in any project; the "clear" control deletes it. Keys never enter it.
- Spec home: `agent-harness.md` gains §"Home session" with the tool list and the boundary; a decision fragment records that the agent runs outside a project.

## 8. Persistence

- **Per project**: the layout (§3.2) is saved in the app DB keyed by project id (W4 recommendation), debounced 500 ms after a change and on `pagehide`. The desktop publishes `data-layout-save`: `pending` from a change until the newest write lands, then `saved`, so a test or an agent can tell the stored record is current. Not in the project folder: layout is a view preference and must not churn git diffs or bundles; it never reaches an export.
- **No project**: one layout under key `home`.
- **Restore**: on open, windows referencing missing nodes are dropped with one toast ("2 windows referred to scenes that no longer exist"); rects are clamped to the current viewport (scaled proportionally if the viewport shrank); a layout that fails to parse falls back to the default (binder + the last scene maximised-less, agent closed).
- **Migration**: `version` field; `packages/windows` has `migrateLayout` with a test per version. Existing prefs (`binderPinned`, `sceneInfoDocked`) seed the first default layout so a Modern writer's arrangement carries over.
- Per device, not synced: the hosted instance does not sync layouts in v1.
- **As built in W-2**: `components/shell/windows/layout-store.ts` keeps `{ layout: serialiseLayout(…), desktop: { w, h } }` under the app-database key `windows.layout:<projectId>`, so a restore can scale from the desktop it was saved on (`viewport`). `pruneLayout` drops windows the desktop does not have yet and document tabs whose node is gone, and one notice at the foot of the desktop says how many ("One window referred to something that no longer exists…"). A record that fails to parse is ignored and the first arrangement is used. A restored agent window opens the agent; an agent that is open without a saved window gets one. The first arrangement opens Scene info beside the page when Modern had it docked. The no-project layout arrived with the no-project desktop in W-5 (§5.8), under `windows.layout.home`. Windows pinned to a codex entry or a folder are kept under their own ids while the entry or folder exists (#1011, §5.10).

## 9. State model, and XState

The window lifecycle is `closed → opening (chunk loading) → normal ↔ minimised ↔ maximised ↔ snapped → closed`, plus transient `dragging`/`resizing`/`keyboard-move`. It meets the org criterion on paper (four or more states; `opening` is async with cancellation if closed while loading). **Recommendation: no XState.**
- The org rule says project frameworks stay unless XState clearly wins, and caotang already has `packages/machine` with typed transition tables and exhaustive checks (`state-machines.md`). The window lifecycle is a per-window table there (`windows.window`), registered and documented like `editor.session`.
- XState v6 is still beta and caotang is not a project that runs it.
- The layout itself (many windows, z-order, presets) is a pure reducer over `Layout`, which is data, not control flow; XState would model it worse.
- The async `opening` step is a lazy `import()` whose cancellation is "ignore the result if the window was closed", handled by the window id check in the reducer.
Revisit only if the window manager gains cross-window workflows with approval or retry (none in scope).

## 10. Browser versus desktop (Electron)

| | Browser | Electron |
|---|---|---|
| Desktop size | the browser viewport | the native window's content area; native window state (maximised, position) saved by the host as today |
| Reserved chords | Ctrl+W, Ctrl+T, Ctrl+Tab, Ctrl+1–9, Alt+Tab never taken | Alt+Space window menu available; native menu **Window** lists open in-app windows and presets |
| Pop-out to a native window | no (popups are blocked and lose IndexedDB locks) | possible later (W5): one in-app window detaches into a `BrowserWindow` sharing the session |
| Several projects | one project per browser tab, as today | one project per native window, as today |
| Fullscreen | Fullscreen API on the desktop element (optional) | native fullscreen |

## 11. Performance

- **First load** (Classic, or Modern with the switch off): unchanged, and its 1,127,000 B gzip ceiling never moves. The `windows` package, the frame and the taskbar load in the on-use `window-manager` chunk only while the switch is on in a wide window (59.7 kB raw, 18.7 kB gzip at W-1; `BUDGET.lazy` caps it at 66 kB and keeps it out of the first load). The window chords live in `app/window-keys.ts`, not `keymap.ts`, so they load with the chunk. Modern's own first load is already measured separately (`modernFirstLoadDelta`); the windowed desktop adds this chunk on demand on top of it.
- **Window bodies are lazy**: each kind maps to an existing or new lazy chunk; a window shows a skeleton frame at its rect immediately (no layout shift) and fills when the chunk resolves. Restoring a project with eight windows loads only visible (non-minimised) bodies; minimised bodies load on restore.
- **Editors**: each document window is one editor instance. Cap at **6 mounted editors** (W9); beyond that the least recently focused minimised document unmounts its editor and remounts on restore; its caret or selection comes back in the same tab, its scroll does not (W-6, §5.9). An editor on screen is never unmounted by the cap.
- **Drag/resize**: transform-only during the gesture, `content-visibility: auto` on window bodies, `contain: layout paint` on each frame; resize commits a new width only on pointer-up for documents (live width during drag uses a scaled snapshot) — measured INP target < 100 ms on a 4×-throttled CPU.
- Glass: backdrop-filter on up to ~10 overlapping windows is expensive; only the focused window and the taskbar get real blur, the others a flat tinted material (also the reduced-transparency look). Built in W-6 (§5.9).

## 12. Migration in phases (no big-bang)

Windowing is a **toggle inside Modern** (W1): Settings › Appearance › *Windows*, a switch shown only when the interface is Modern, stored as the app-level pref `caotang.modern.windows`, off by default. Off is exactly today's Modern; Classic is untouched and never reads the pref. Each phase ships behind the toggle and is usable on its own.

| Phase | Scope | Done when |
|---|---|---|
| **W-0 Model** | `packages/windows`: types, reducer, snapping, presets, clamp, serialise/migrate; `windows.window` table in `packages/machine`; spec `docs/architecture/window-manager.md` + decision fragment | Unit tests cover every reducer action, snap zone, preset at 3 widths, clamp, RTL mirroring, migration; exhaustive machine check green; `pnpm verify` green |
| **W-1 Desktop + frame + taskbar** | The Modern *Windows* toggle; `WindowedShell` in the lazy `window-manager` chunk renders today's Modern regions as windows (one document window = the current editor, binder, inspector, agent companion); frame, move/resize/snap, minimise/restore/maximise, taskbar, live region | e2e: open, move, resize, snap, minimise to taskbar, restore, close by pointer and by keyboard; axe clean; first-load gate line added and under cap |
| **W-2 Persistence** | Layout per project in the app DB; home layout; restore with clamp and missing-node toast; seeding from Modern prefs | e2e: reload restores rects/z/state; deleting a scene drops its window with the toast; viewport shrink clamps |
| **W-3 Tabbed document windows + side by side** | Tab strip in document windows (UI SDK `tabs`); binder opens into tabs; drag a tab out into its own window or onto another strip; keyboard equivalents; several document windows (the active tab mounts the editor); presets, chords, mounted-editor cap | e2e: open three scenes → three tabs in one window; drag one out → second window; side-by-side preset; typing in each saves to the right file; Ctrl+Alt+N detaches by keyboard; dropping on another strip joins it; the cap unmounts and restores without losing selection |
| **W-4 Remaining kinds** | codex entries, board, timeline, pictures, findings/activity/trace, settings, projects as windows; Start launcher | Modern's reachability test (`MODERN_HOMES`) gets a windowed column and passes |
| **W-5 Agent without a project** | `agent:home` session, setup tools with approval, help retrieval, Home as a window, first-run flow | e2e with the mock provider: no project → ask a question → create a project through the agent with approval; demo provider answers without a key; no project tool is callable |
| **W-6 Polish and default** | Electron window menu and native **Window** menu, animations, reduced-motion/transparency, visual baselines, guide + changelog; decide the toggle's default | Visual baselines committed through `visual-baselines.yml`; three-browser e2e green; guide EN/DE updated |

W-5 depends only on W-1 (it needs the desktop), so it can run in parallel with W-3/W-4.

## 13. Test strategy

- **Unit (Vitest)**: `packages/windows` pure functions (snap geometry tables, presets × widths × RTL, clamp, migrations; tabs: open-into-focused, one tab per node, detach/attach/reorder, last tab closes the window), the `windows.window` table's exhaustive check, the home-agent tool boundary (no project tool reachable).
- **E2E (Playwright)**: `e2e/windows/*.spec.ts` (one case asserts toggle off = Modern unchanged), one spec per phase's done criteria; pointer and keyboard paths for every action; screen-reader announcements asserted on the live region text; agent home with the mock and demo providers only (never a real key).
- **A11y**: `e2e/a11y-surfaces.spec.ts` gains the windowed desktop with 3 windows and a minimised one.
- **Visual baselines** via `visual-baselines.yml`: desktop empty (home agent + projects), one document, side by side, three columns, grid, minimised to taskbar, snap preview, focus mode; light/dark; LTR/RTL for side by side. Chromium baselines gate, Firefox/WebKit informative as today.
- **Performance**: bundle gate line (§11); an e2e that opens 8 windows and asserts long tasks under 200 ms during a drag (trace-based, Chromium only).
- **Electron**: `desktop-smoke.yml` opens the windowed desktop and invokes the native Window menu once.
