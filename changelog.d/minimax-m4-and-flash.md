---
section: Changed
---

- A MiniMax key now sets up `MiniMax-M4` first, with `MiniMax-M4-Highspeed` and `MiniMax-M3.1-Flash` beside it: thinking levels Low to Max, the model's thinking is sent back with its tool calls, and the listed prices, including cache reads, are used for costs. Profiles that name `MiniMax-M3` or the Flash preview id keep working.
- MiniMax M4 and M3.1-Flash think at Medium until you pick another level. Left to itself MiniMax thinks at Max, where a scene draft takes a minute or more; Medium keeps a draft around 15 s.
- A pasted MiniMax key (`sk-api-` or `sk-cp-`) names MiniMax by itself, so there is no provider to pick.
- `MiniMax-M3` no longer writes its `<think>` block into replies and drafts.
