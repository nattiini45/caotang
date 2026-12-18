/**
 * The agent panel's request-context state: the writer's pinned and left-out context, attached
 * passages and external resources (kept in the panel memory), the MCP resource catalog and the
 * preview of the typed request. Used by `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '@lingui/core/macro';
import type { AgentAttachment, ContextOverrides, ContextRef, RequestContextPreview } from '@caotang/harness';
import type { ExternalResourceDescriptor } from '@caotang/mcp-client';
import type { AgentController, AgentSnapshot } from '../../app/agent.js';
import { chooseContext } from '../../app/context-choices.js';
import type { ProjectSession } from '../../app/session.js';
import { memoryFor, type PassageChip, type ResourceChip } from './panel-memory.js';

export function usePanelContext({ agent, session, intent, open, snapshot, sessionVersion }: {
  readonly agent: AgentController;
  readonly session: ProjectSession;
  readonly intent: string;
  readonly open: boolean;
  readonly snapshot: AgentSnapshot;
  readonly sessionVersion: number;
}) {
  const [commandsVersion, refreshCommands] = useState(0);
  useEffect(() => {
    const client = session.commandClient();
    const refresh = (): void => refreshCommands((value) => value + 1);
    const offHealth = client?.onHealthChange(refresh);
    const offTools = client?.onToolListChanged(refresh);
    return () => { offHealth?.(); offTools?.(); };
  }, [session]);
  const [contextOverrides, setContextOverrides] = useState(() => memoryFor(agent).contextOverrides);
  const updateContext = useCallback((next: ContextOverrides): void => {
    memoryFor(agent).contextOverrides = next;
    setContextOverrides(next);
  }, [agent]);
  const [resources, setResources] = useState<readonly ResourceChip[]>(() => memoryFor(agent).resources);
  const [passages, setPassages] = useState<readonly PassageChip[]>(() => memoryFor(agent).passages);
  useEffect(() => {
    memoryFor(agent).resources = resources;
  }, [agent, resources]);
  useEffect(() => {
    memoryFor(agent).passages = passages;
  }, [agent, passages]);
  const resourceKey = (choice: ExternalResourceDescriptor): string => `${choice.serverKey}:${choice.uri}`;
  // Passage chips come first: they are what the writer attached most recently, and assembly keeps the order it is given.
  const readyAttachments = useMemo(() => [
    ...passages.map((chip) => chip.attachment as AgentAttachment),
    ...resources.flatMap((resource) => resource.status === 'ready' ? [resource.attachment as AgentAttachment] : []),
  ], [passages, resources]);
  const resourceChoices = useMemo(() => {
    void commandsVersion;
    const client = session.commandClient();
    if (client === undefined) return [];
    return client.settings().servers.flatMap((server) => server.enabled && client.healthOf(server.key)?.state !== 'configured'
      ? client.listResources(server.key).filter((resource) => !resource.template)
      : []);
  }, [session, commandsVersion]);
  useEffect(() => {
    if (!open || !/(?:^|\s)@[^\s@]*$/u.test(intent)) return undefined;
    const client = session.commandClient();
    if (client === undefined) return undefined;
    let current = true;
    for (const server of client.settings().servers) {
      if (!server.enabled || client.healthOf(server.key)?.state === 'configured') continue;
      void client.refreshCatalog(server.key).catch(() => undefined).then(() => {
        if (current) refreshCommands((value) => value + 1);
      });
    }
    return () => { current = false; };
  }, [agent, intent, open, session]);
  const attachResource = (choice: ExternalResourceDescriptor): void => {
    const key = resourceKey(choice);
    if (resources.length >= 8 || resources.some((resource) => resource.key === key && resource.status !== 'failed')) return;
    setResources((current) => [...current.filter((resource) => resource.key !== key), { status: 'reading', key, choice }]);
    void session.readMcpResource(choice.serverKey, choice.uri).then((result) => {
      setResources((current) => current.map((resource) => {
        if (resource.key !== key || resource.status !== 'reading') return resource;
        return result.ok
          ? { status: 'ready', key, choice, attachment: result.value }
          : { status: 'failed', key, choice, error: result.error.message };
      }));
    }).catch((error: unknown) => {
      setResources((current) => current.map((resource) => resource.key === key && resource.status === 'reading'
        ? { status: 'failed', key, choice, error: error instanceof Error ? error.message : String(error) }
        : resource));
    });
  };
  const choose = (ref: ContextRef, choice: 'pin' | 'exclude' | 'remove'): void => updateContext(chooseContext(contextOverrides, ref, choice));
  const [typedContext, setTypedContext] = useState<{ intent: string; choices: ContextOverrides; attachments: readonly AgentAttachment[]; source: AgentSnapshot; version: number; request: RequestContextPreview } | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || snapshot.busy || snapshot.providerName === null || intent.trim() === '' || intent.trimStart().startsWith('/')) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void agent.previewRequest(intent, { contextOverrides, attachments: readyAttachments }).then((request) => {
        if (!current) return;
        setContextError(null);
        if (request !== null) setTypedContext({ intent, choices: contextOverrides, attachments: readyAttachments, source: snapshot, version: sessionVersion, request });
      }).catch(() => { if (current) setContextError(t`The context preview could not load. Edit the request to try again.`); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [agent, intent, contextOverrides, readyAttachments, open, sessionVersion, snapshot]);
  return { contextOverrides, updateContext, resources, setResources, passages, setPassages, readyAttachments, resourceChoices, resourceKey, attachResource, choose, typedContext, contextError, setContextError };
}
