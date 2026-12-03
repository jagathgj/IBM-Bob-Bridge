/**
 * Registers the bridge's MCP shim in Bob's MCP settings file.
 * Must NOT import 'vscode' (unit-tested under plain node).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const SERVER_KEY = 'ibm-bob-bridge';

// Only read-only tools are pre-approved; anything that changes state still asks Bob's user.
export const READ_ONLY_TOOLS = ['terminal_list', 'terminal_read_output', 'editor_active', 'editor_tabs', 'workspace_info', 'diagnostics_get', 'env_info', 'events_poll'];

export interface McpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
  alwaysAllow?: string[];
  [k: string]: unknown;
}

export type RegisterResult = 'added' | 'updated' | 'unchanged';

export function mcpSettingsPath(): string {
  return process.env.BOB_MCP_SETTINGS || path.join(os.homedir(), '.bob', 'settings', 'mcp.json');
}

/**
 * The shim is launched with the runtime that is already running this extension (Bob's bundled Node, via
 * ELECTRON_RUN_AS_NODE), so no separate Node.js install or PATH entry is needed. GUI-launched editors
 * often do not inherit the shell PATH, which makes a bare `node` command unreliable.
 */
export function serverEntry(extensionPath: string, execPath: string = process.execPath): McpServerEntry {
  return {
    command: execPath,
    args: [path.join(extensionPath, 'dist', 'bridge.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    alwaysAllow: [...READ_ONLY_TOOLS],
  };
}

/** True when the registered launch command already matches what this install would write. */
export function isCurrent(current: McpServerEntry, wanted: McpServerEntry): boolean {
  return (
    current.command === wanted.command &&
    JSON.stringify(current.args) === JSON.stringify(wanted.args) &&
    current.env?.ELECTRON_RUN_AS_NODE === wanted.env?.ELECTRON_RUN_AS_NODE
  );
}

function readConfig(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  if (text.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Correct the file, or run "IBM Bob Bridge: Copy MCP Server Config" and add the entry manually.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} must contain a JSON object at the top level.`);
  }
  return parsed as Record<string, unknown>;
}

/** Returns the registered entry, or undefined if the file is missing/unreadable/has no entry. */
export function getRegistered(file: string): McpServerEntry | undefined {
  try {
    const servers = readConfig(file).mcpServers as Record<string, McpServerEntry> | undefined;
    return servers?.[SERVER_KEY];
  } catch {
    return undefined;
  }
}

/**
 * Adds or refreshes only the `ibm-bob-bridge` entry, leaving every other server and top-level key intact.
 * An existing entry keeps its own alwaysAllow list (the user may have customised it); only the launch
 * command/args are refreshed, since the extension path changes with every version.
 */
export function registerServer(file: string, extensionPath: string): RegisterResult {
  const config = readConfig(file);
  const servers = (config.mcpServers ?? {}) as Record<string, McpServerEntry>;
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error(`The "mcpServers" property in ${file} must be an object.`);

  const wanted = serverEntry(extensionPath);
  const current = servers[SERVER_KEY];
  if (current && isCurrent(current, wanted)) return 'unchanged';

  servers[SERVER_KEY] = current ? { ...current, command: wanted.command, args: wanted.args, env: { ...current.env, ...wanted.env } } : wanted;
  config.mcpServers = servers;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  return current ? 'updated' : 'added';
}
