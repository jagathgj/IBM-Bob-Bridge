/**
 * Stdio MCP server that Bob launches. It holds no VS Code logic: every tool call is
 * forwarded to the extension's loopback API of the matching Bob/VS Code window.
 * Runs as a separate process, so it must NOT import 'vscode'.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { InstanceInfo, listInstances, pickInstance } from './discovery';
import { TOOL_DEFS } from './toolDefs';

const MAX_TEXT = 200_000;

async function callExtension(inst: InstanceInfo, tool: string, args: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const res = await fetch(`http://127.0.0.1:${inst.port}/call/${tool}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${inst.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(args ?? {}),
    signal: AbortSignal.timeout(11 * 60 * 1000),
  });
  return (await res.json()) as { ok: boolean; result?: unknown; error?: string };
}

/** Workspace hint: IBM_BOB_BRIDGE_WORKSPACE env var, else the directory Bob started us in. */
const hint = process.env.IBM_BOB_BRIDGE_WORKSPACE || process.cwd();

const server = new McpServer({ name: 'ibm-bob-bridge', version: '0.1.1' });

for (const def of TOOL_DEFS) {
  server.registerTool(
    def.name,
    {
      description: def.description,
      inputSchema: def.shape,
      annotations: { readOnlyHint: def.readOnly, openWorldHint: false },
    },
    async (args: Record<string, unknown>) => {
      const fail = (msg: string) => ({ isError: true, content: [{ type: 'text' as const, text: msg }] });
      const all = listInstances();
      const inst = pickInstance(hint, all);
      if (!inst) return fail('No Bob window running the IBM Bob Bridge extension was found. Install and enable the extension, then reload the window.');
      try {
        const out = await callExtension(inst, def.name, args);
        if (!out.ok) return fail(out.error ?? 'The extension returned an unspecified error.');
        let text = JSON.stringify(out.result, null, 2) ?? 'null';
        if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '\n…[Output truncated by IBM Bob Bridge]';
        return { content: [{ type: 'text' as const, text }] };
      } catch (e) {
        return fail(`Could not reach the IBM Bob Bridge extension on port ${inst.port}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  );
}

server.connect(new StdioServerTransport()).catch((e) => {
  console.error('IBM Bob Bridge failed to start:', e);
  process.exit(1);
});
