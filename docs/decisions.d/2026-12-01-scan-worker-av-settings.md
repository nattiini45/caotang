---
section: Media track
---

- The deterministic scan worker's projection carries exactly the AV show settings the checks read — `targetRuntimeSec`, `speechRateWpm`, `ratePreset`, `cueVocabulary` and `defaultSpeaker` — and no feed, enclosure, presentation or unknown `showMeta` field. Why: the AV checks need the show's timing and speaker rules in a background Findings scan, while the worker projection's privacy rule still copies nested media input field by field instead of wholesale [owner 2026-12-01; #215].
