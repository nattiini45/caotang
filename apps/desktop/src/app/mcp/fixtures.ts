/**
 * The development fixture wire factory: answers the MCP servers a development page names in `__caotangMcpFixture` instead of
 * the network (see the module note in mcp.ts). The end-to-end suite uses it; a shipped build never calls it. Part of the
 * app's MCP client (mcp.ts).
 */
import { t } from '@lingui/core/macro';
import { createMockWire, createStreamableHttpWire, WireError, type WireFactory, type WirePrompt, type WireProgress, type WireResource, type WireResourceTemplate, type WireTool } from '@caotang/mcp-client';

/* lingui-set comment="Interpolated values: key" */

/** A fixture a development page may install to answer a server without a network (see the module note). */
interface FixtureServer {
  readonly tools: readonly WireTool[];
  readonly content?: readonly unknown[];
  /** What the server lists beyond tools. A fixture with none of these advertises none. */
  readonly resources?: readonly WireResource[];
  readonly templates?: readonly WireResourceTemplate[];
  readonly prompts?: readonly WirePrompt[];
  /** The text one resource read returns. The fixture serves it for every listed resource URI, as text/markdown. */
  readonly resourceText?: string;
  /** When set, listing resources fails with this reason, and the tools stay listed. */
  readonly resourcesError?: string;
  /**
   * A tool whose call takes time: it reports each of `progress` (300 ms apart), then answers with `content`, or, with `hold`, stays running until the
   * caller stops it. `globalThis.__caotangMcpFixtureCancelled` counts the calls that ended without an answer.
   */
  readonly slow?: { readonly tool: string; readonly progress?: readonly WireProgress[]; readonly hold?: boolean };
  /**
   * A mid-call question the fixture's server asks when `tool` is called: the raw params are checked through the client's
   * own validation before the card opens, exactly as the real wire does. The writer's answer is recorded on
   * `globalThis.__caotangMcpFixtureElicit` for the test.
   */
  readonly elicit?: { readonly tool: string; readonly params: unknown };
}

/**
 * The transport a development page's fixture asks for: the fixture's scripted server for each URL it names, and the SDK's wire
 * for every other. The scripted server reads its tool list on every listing, so a test changes what the server lists by
 * changing the fixture's `tools`. Returns `undefined` when no fixture is installed. App.tsx calls this only in a development
 * build, so a production bundle never reads the fixture.
 */
export function fixtureWireFactory(): WireFactory | undefined {
  const fixtures = (globalThis as { __caotangMcpFixture?: Readonly<Record<string, FixtureServer>> }).__caotangMcpFixture;
  if (fixtures === undefined) return undefined;
  return (server, deps) => {
    // A local-process server has no URL to match a fixture by; the default wire handles both transports.
    if (server.transport !== 'http') return createStreamableHttpWire(server, deps);
    const fixture = Object.prototype.hasOwnProperty.call(fixtures, server.url) ? fixtures[server.url] : undefined;
    if (fixture === undefined) return createStreamableHttpWire(server, deps);
    return createMockWire({
      get listTools() {
        return [...fixture.tools];
      },
      get resources() {
        return fixture.resources === undefined ? undefined : [...fixture.resources];
      },
      get templates() {
        return fixture.templates === undefined ? undefined : [...fixture.templates];
      },
      get prompts() {
        return fixture.prompts === undefined ? undefined : [...fixture.prompts];
      },
      getPrompt: (name, args) => ({ messages: [{ role: 'user', content: { type: 'text', text: JSON.stringify({ name, args, content: fixture.content ?? [] }) } }] }),
      readResource: (uri) => [{ uri, mimeType: 'text/markdown', text: fixture.resourceText ?? `fixture-resource-${uri}` }],
      ...(fixture.resourcesError === undefined
        ? {}
        : {
            fail: (phase: string) => {
              if (phase === 'resources') throw new WireError('protocol', fixture.resourcesError ?? '');
            },
          }),
      respond: () => ({ content: [...(fixture.content ?? [])], isError: false }),
      run: (tool, _args, call) => {
        const elicit = fixture.elicit;
        const slow = fixture.slow;
        if ((slow === undefined || slow.tool !== tool) && (elicit === undefined || elicit.tool !== tool)) return undefined;
        return (async () => {
          if (elicit !== undefined && elicit.tool === tool) {
            const answer = await call.elicit(elicit.params);
            const counter = globalThis as { __caotangMcpFixtureElicit?: unknown };
            counter.__caotangMcpFixtureElicit = answer;
            if (answer.action !== 'accept') throw new WireError('abort', t`the writer answered ${{ action: answer.action }}`);
          }
          try {
            for (const report of slow?.progress ?? []) {
              await call.wait(300);
              call.progress(report);
            }
            if (slow?.hold === true) await call.wait(60 * 60 * 1000);
          } catch (error) {
            const counter = globalThis as { __caotangMcpFixtureCancelled?: number };
            counter.__caotangMcpFixtureCancelled = (counter.__caotangMcpFixtureCancelled ?? 0) + 1;
            throw error;
          }
          return { content: [...(fixture.content ?? [])], isError: false };
        })();
      },
    }, { serverKey: server.key, serverName: server.name, ...(deps.elicit === undefined ? {} : { elicit: deps.elicit }) });
  };
}
