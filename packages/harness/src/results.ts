/**
 * What a tool answers — [agent-harness.md §3](../../../docs/architecture/agent-harness.md), "Result schemas".
 *
 * Every callable row declares the shape of `ToolValue.data` in the same `ParamSpec` vocabulary its params use, and the registry
 * derives `resultSchema` from it exactly as it derives `schema` from `params`. Two readers use it: an outside host (the MCP
 * server advertises it as `outputSchema`) and the tests (`testing.ts` checks every successful value against its row, so a field
 * that is renamed or dropped fails with the JSON path). The model never reads a result schema: it still receives
 * `{ tool, ok, data }`, and a schema in the prompt would spend the context that tool deferral saves.
 *
 * `ToolResults` is the same declaration as a TypeScript type, for code that reads a result by key. It is written by hand beside
 * the spec, and `SpecAgrees` (checked in `test/result-types.test.ts`) fails the build when the two disagree on which keys a result
 * has and which of them are required.
 *
 * **Open or closed.** A closed row refuses a key its spec does not list. The thirteen callable v0.1 rows and `tool.search` are
 * closed. The rest are open (`resultClosed: false`): they list what they return, and a key not yet listed is allowed, so a
 * declaration can never break a tool. `RESULT_CLOSED` is the checklist; the target is every row closed.
 */

export * from './results/specs.js';
export * from './results/types.js';
