---
section: Media track
---

- [delegated 2026-11-30] The AV coherence checks are document checks, not project-structure exceptions: an episode finding quotes the episode body, a document scope that names the episode evaluates it, and an episode outside the scan's document scope is not raised or cleared by that scan. `av.speaker-unknown` is deduplicated by speaker label within one episode, while `av.runtime-overrun` names the segments whose chosen durations depend on speech-rate estimates. Why: episodes are ordinary Markdown documents even when a show groups them, so the coherence evidence and scope contract applies to them directly; the speaker and runtime wording is the issue's own writer-facing rule (#215).
