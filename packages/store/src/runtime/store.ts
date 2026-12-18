/**
 * The IndexedDB runtime store — [project-format.md §4](docs/architecture/project-format.md) and
 * [§8](docs/architecture/project-format.md). One module per concern, re-exported here: the schema and its refusals
 * (`schema.ts`), the connection and the transaction primitive (`transact.ts`), a project's manifest and bodies
 * (`project-state.ts`), and the rows beside them (`side-files.ts`).
 */

export * from './schema.js';
export * from './transact.js';
export * from './project-state.js';
export * from './side-files.js';
