// A tiny MCP server over stdio, for tests: answers the legacy handshake, lists one tool and calls it.
import process from 'node:process';

let buffer = '';
const tools = [{ name: 'ping', description: 'Reply with pong and the arguments.', inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }];
const send = (message) => { process.stdout.write(JSON.stringify(message) + '\n'); };
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (line === '') continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined) continue;
    switch (msg.method) {
      case 'server/discover':
        fail(msg.id, -32601, 'Method not found');
        break;
      case 'initialize':
        reply(msg.id, { protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'stdio-fixture', version: '1.0.0' } });
        break;
      case 'tools/list':
        reply(msg.id, { tools });
        break;
      case 'tools/call':
        reply(msg.id, { content: [{ type: 'text', text: 'pong:' + JSON.stringify((msg.params && msg.params.arguments) || {}) }], isError: false });
        break;
      default:
        fail(msg.id, -32601, 'Method not found');
    }
  }
});
