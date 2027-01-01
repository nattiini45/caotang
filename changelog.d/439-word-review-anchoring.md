---
section: Fixed
---

- A review keeps a change that only adds or removes a space or a tab, and a comment that spanned words a change deleted stays on the words that remain (#439).
- A comment whose passage is gone from the scene is no longer written over other words: a Word compile leaves it out and the compile log says so (#439).
- A pending deletion follows the text around it after the scene was edited, so a Word compile marks it where it belongs instead of leaving it out (#439).
- A suggestion keeps its own reviewer's name after other suggestions were resolved, instead of crediting a different reviewer (#439).
- An emoji is no longer cut in half when a review is derived or re-anchored (#439).
- A very large rewrite is refused before the review is derived, instead of stalling the page that shows the import (#439).
- Opening a scene's review no longer discards typing that is not saved yet: the review waits until the scene is opened again (#439).
- A review that arrives late no longer replaces newer text that a load or the agent put into the scene (#439).
- The rejected text of a review is never shown as the scene's text while the review is being prepared (#439).
- Resolving a suggestion no longer loses the stored review when the scene's save fails or another text was stored: the review is written only once the scene holds the text the choice was made against, and the choice is asked for again otherwise (#439).
- Leaving a scene right after resolving a suggestion no longer abandons the choice: the scene's text and its review are both stored (#439).
- Undo and redo of a choice now bring the stored review back or take it away with the marks, with the reviewer's name and date (#439).
- A comment from a Word file is placed on the passage it was written against, not on an earlier passage that reads the same (#439).
- A scene that a tracked change inserted as a whole keeps its review, and a scene whose matching is ambiguous is imported without one instead of with a guessed one (#439).
- The Word import preview now says how many suggestions and comments the import keeps, and which scenes it must import without their tracked changes, and why (#439).
