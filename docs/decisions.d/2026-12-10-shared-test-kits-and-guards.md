---
section: Command bus and undo
---

- A test that dispatches through the bus builds it with `@caotang/bus/testing` (`createTestBus`, `command`, `okValue`, `expectOk`, `refusalOf`, `expectRefusal`, `fixedClock`), and a store test builds its fixtures and runtime stores with `@caotang/store/testing` (`projectWith`, `codexEntry`, `storeHarness`, `openTestStore` and `trackStore` with `closeOpenedStores`, `ManualClock`, `settle`). Neither file imports a test runner, and no app module may import either, so neither reaches a built chunk. The small value and byte helpers many packages had copied (`isRecord`, `unknownKeys`, `messageOf`, `clamp`, `escapeXml`, `concatBytes`, `crc32`, `toHex`, `encodeBase64`, `decodeBase64`, and the synchronous `sha256HexOfBytes`/`sha256HexOfText`) live in `@caotang/ids`, each behaving as the most common copy did; a copy that behaves differently keeps its own helper. [delegated 2026-12-10]
