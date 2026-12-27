---
section: Providers
---

- A preset whose browser preflight is answered differently from request to request keeps the `cors` status a writer should expect (`blocked` for Z.ai, whose chat preflight allowed 11 of 45 requests and read in 2 of 14 fresh browser attempts on 2026-12-27) and sets `corsVaries: true` with a `corsNote`; the CORS sweep probes it and records a `cors-varies` annotation with no assertion, while every other `ok` and `blocked` row keeps its assertion. Why: the provider flips between requests, so asserting one answer turns CI red at random. [delegated 2026-12-27]
