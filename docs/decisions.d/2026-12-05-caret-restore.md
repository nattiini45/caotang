---
section: Editor
---

- [delegated 2026-12-05] The windowed desktop's kept caret is the last **range** the writer made, not the caret read while the window unmounts: closing a window moves focus to its own close button, and the browser answers by collapsing the selection, so a range read then is a bare caret that was never the writer's. `revealRange` also writes the range into the browser's selection when the editor does not hold focus yet, because ProseMirror writes the DOM only for an editor that owns the selection; a restored range that never reached the DOM is the range the writer's next keystroke does not extend (#1039).
- [delegated 2026-12-05] The editor's `getSelection` and `getCaret` answer from the browser's own selection, mapped through the view, rather than only from ProseMirror's committed `state.selection`: the view adopts a DOM selection on its observer's turn, so a read in the same task as the keystroke would answer the range from before it. ProseMirror's rule that the DOM is the editor's to read is kept by answering from the state when the browser's ends are not both inside this editor (#1039).
