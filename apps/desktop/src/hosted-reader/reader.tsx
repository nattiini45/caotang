import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import { isBodyType, type TreeNode } from '@caotang/store';
import { parse } from '@caotang/editor';
import { Prose } from './prose.js';
import { readHostedSnapshot, type ReaderSource } from './read.js';

type Snapshot = Awaited<ReturnType<typeof readHostedSnapshot>>;
type Load<T> = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; value: T };

/** A read that may fail and be tried again: its state, and the retry that starts it over. Nothing lands once the reader is closed. */
function useLoad<T>(read: () => Promise<T>, signal: AbortSignal): readonly [Load<T>, () => void] {
  const [result, setResult] = useState<Load<T>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    const land = (next: Load<T>): void => {
      if (current && !signal.aborted) setResult(next);
    };
    void read().then((value) => land({ kind: 'ready', value }), () => land({ kind: 'failed' }));
    return () => { current = false; };
  }, [read, signal, attempt]);
  const retry = (): void => {
    setResult({ kind: 'loading' });
    setAttempt((count) => count + 1);
  };
  return [result, retry];
}

function RetryButton({ onClick }: { onClick: () => void }): ReactNode {
  return <Button className="reader-retry" onClick={onClick}><Trans>Try again</Trans></Button>;
}

function BinderGroup({ childrenOf, parent, selected, select }: {
  childrenOf: ReadonlyMap<string, readonly TreeNode[]>;
  parent: string;
  selected: string | undefined;
  select: (node: TreeNode) => void;
}): ReactNode {
  const nodes = childrenOf.get(parent);
  if (!nodes?.length) return null;
  return <ul>{nodes.map((node) => (
    <li key={node.id}>
      {isBodyType(node.type) ? (
        <Button className="reader-entry" aria-current={selected === node.id ? 'true' : undefined}
          onClick={() => select(node)}><bdi>{node.title}</bdi></Button>
      ) : (
        <span className="reader-group">
          {node.id === 'manuscript' ? <Trans>Manuscript</Trans> : node.id === 'research' ? <Trans>Research</Trans> : <bdi>{node.title}</bdi>}
        </span>
      )}
      <BinderGroup childrenOf={childrenOf} parent={node.id} selected={selected} select={select} />
    </li>
  ))}</ul>;
}

function DocumentBody({ snapshot, node, signal }: { snapshot: Snapshot; node: TreeNode; signal: AbortSignal }) {
  const read = useCallback(async (): Promise<ReactNode> => {
    const text = await snapshot.body(node);
    return node.type === 'document' && node.kind !== 'screenplay' && node.kind !== 'av-script'
      ? <Prose node={await parse(text)} />
      : <pre>{text}</pre>;
  }, [snapshot, node]);
  const [result, retry] = useLoad(read, signal);
  return (
    <article className="reader-document">
      <h2 dir="auto">{node.title}</h2>
      {result.kind === 'loading' && <p role="status"><Trans>Loading…</Trans></p>}
      {result.kind === 'failed' && (
        <div>
          <p role="alert"><Trans>The file could not be read.</Trans></p>
          <RetryButton onClick={retry} />
        </div>
      )}
      {result.kind === 'ready' && <div className="reader-prose" dir="auto" lang={snapshot.manifest.project.language}>{result.value}</div>}
    </article>
  );
}

function SnapshotView({ snapshot, signal }: { snapshot: Snapshot; signal: AbortSignal }) {
  const { manifest } = snapshot;
  const childrenOf = new Map<string, TreeNode[]>();
  for (const node of manifest.tree) {
    if (node.parentId === null) continue;
    const siblings = childrenOf.get(node.parentId);
    if (siblings) siblings.push(node);
    else childrenOf.set(node.parentId, [node]);
  }
  for (const siblings of childrenOf.values()) siblings.sort((a, b) => a.order - b.order);
  const pending = [...childrenOf.get('root') ?? []].reverse();
  let first: TreeNode | undefined;
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (isBodyType(node.type)) { first = node; break; }
    const children = childrenOf.get(node.id);
    if (children) for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]!);
  }
  const [chosen, choose] = useState<TreeNode | undefined>(undefined);
  const node = chosen ?? first;
  return (
    <>
      <header className="reader-header">
        <h1 dir="auto">{manifest.project.name}</h1>
        <span className="reader-mode"><Trans>Read only</Trans></span>
      </header>
      <div className="reader-layout">
        <div className="reader-rail">
          <nav className="reader-binder" aria-labelledby="reader-binder-label">
            <h2 id="reader-binder-label"><Trans>Binder</Trans></h2>
            <BinderGroup childrenOf={childrenOf} parent="root" selected={node?.id} select={choose} />
          </nav>
        </div>
        <main id="reader-page" className="reader-page" tabIndex={-1}>
          {node ? <DocumentBody key={node.id} snapshot={snapshot} node={node} signal={signal} />
            : <p className="reader-document"><Trans>This project has no documents to read.</Trans></p>}
        </main>
      </div>
    </>
  );
}

export function HostedReader({ source }: { source: ReaderSource }) {
  const read = useCallback(() => readHostedSnapshot(source), [source]);
  const [result, retry] = useLoad(read, source.signal);
  return (
    <div className="hosted-reader">
      {result.kind === 'ready' ? (
        <>
          <a className="reader-skip" href="#reader-page"><Trans>Skip to the page</Trans></a>
          <SnapshotView snapshot={result.value} signal={source.signal} />
        </>
      ) : (
        <main className="reader-state">
          <h1><Trans>Read only</Trans></h1>
          {result.kind === 'loading' ? <p role="status"><Trans>Reading the project</Trans></p> : (
            <>
              <p role="alert"><Trans>This project could not be read.</Trans></p>
              <RetryButton onClick={retry} />
            </>
          )}
        </main>
      )}
    </div>
  );
}
