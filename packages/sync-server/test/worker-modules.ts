import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

function read(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url).href), 'utf8');
}

const transpiled = new Map<string, { source: string; output: string }>();

function transpile(path: string): string {
  const source = read(path);
  const cached = transpiled.get(path);
  if (cached?.source === source) return cached.output;
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  transpiled.set(path, { source, output });
  return output;
}

export function workerModules(appendToEntry = ''): { type: 'ESModule'; path: string; contents: string }[] {
  return [
    { type: 'ESModule', path: 'src/index.mjs', contents: transpile('../src/index.ts') + appendToEntry },
    { type: 'ESModule', path: 'src/account-key-record.js', contents: transpile('../src/account-key-record.ts') },
    { type: 'ESModule', path: 'src/account-vault.js', contents: transpile('../src/account-vault.ts') },
    { type: 'ESModule', path: 'src/accounts.js', contents: transpile('../src/accounts.ts') },
    { type: 'ESModule', path: 'src/auth.js', contents: transpile('../src/auth.ts') },
    { type: 'ESModule', path: 'src/desktop-grant.js', contents: transpile('../src/desktop-grant.ts') },
    { type: 'ESModule', path: 'src/fingerprint.js', contents: transpile('../src/fingerprint.ts') },
    { type: 'ESModule', path: 'src/http.js', contents: transpile('../src/http.ts') },
    { type: 'ESModule', path: 'src/hub.js', contents: transpile('../src/hub.ts') },
    { type: 'ESModule', path: 'src/project-lease.js', contents: transpile('../src/project-lease.ts') },
    { type: 'ESModule', path: 'src/project-records.js', contents: transpile('../src/project-records.ts') },
    { type: 'ESModule', path: 'src/quota-lifecycle.js', contents: transpile('../src/quota-lifecycle.ts') },
    { type: 'ESModule', path: 'src/quota.js', contents: transpile('../src/quota.ts') },
    { type: 'ESModule', path: 'src/storage.js', contents: transpile('../src/storage.ts') },
    { type: 'ESModule', path: 'src/tickets.js', contents: transpile('../src/tickets.ts') },
    { type: 'ESModule', path: 'account-policy.mjs', contents: read('../account-policy.mjs') },
  ];
}
