---
section: Added
---

- The editor's end-to-end suite drives 500 scripted pinyin, kana and Hangul input-method compositions through Chromium's DevTools protocol, across a paragraph, headings, lists, a blockquote, a degraded table row and stored marks, and fails on any lost, doubled or stray character or a commit-to-paint p95 over 33 ms. A separate `ime (chromium)` CI job runs it (#397).
