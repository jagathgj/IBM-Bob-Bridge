/**
 * Installs the /bridge and /ibm-bob-bridge slash commands as markdown files in Bob's global commands folder.
 * Must NOT import 'vscode' (unit-tested under plain node).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Marks files this extension owns, so upgrades refresh them and user-authored files are never overwritten. */
export const MANAGED_MARKER = '<!-- Managed by the IBM Bob Bridge extension. -->';

export const COMMAND_NAMES = ['bridge', 'ibm-bob-bridge'] as const;

const BODY = `${MANAGED_MARKER}
Use the \`ibm-bob-bridge\` MCP server to work with the IBM Bob editor and its integrated terminals.

If the user typed a request after this command, carry it out with the \`ibm-bob-bridge\` tools. Prefer them over built-in tools whenever the work involves a visible terminal, the open editors, or another VS Code API.

If the user typed nothing else, check the connection. Call \`env_info\` and \`workspace_info\`, and then report the editor name, the workspace folders, and the open terminals from \`terminal_list\`.

The main tool groups are:
- Terminals: \`terminal_create\`, \`terminal_run\`, \`terminal_send_text\`, \`terminal_read_output\`, \`terminal_control\`
- Editors and files: \`editor_active\`, \`document_read\`, \`document_edit\`, \`fs_read\`, \`fs_write\`
- Workspace and diagnostics: \`workspace_info\`, \`diagnostics_get\`
- Any VS Code API: \`vscode_api\`, \`command_execute\`

If the \`ibm-bob-bridge\` tools are not available, tell the user to reload the window and start a new chat.
`;

function content(description: string): string {
  return `---\ndescription: ${description}\n---\n${BODY}`;
}

const DESCRIPTIONS: Record<(typeof COMMAND_NAMES)[number], string> = {
  bridge: 'Use IBM Bob Bridge to run terminal commands and control the editor',
  'ibm-bob-bridge': 'Use IBM Bob Bridge to run terminal commands and control the editor',
};

export function commandsDir(): string {
  return process.env.IBM_BOB_COMMANDS_DIR || path.join(os.homedir(), '.bob', 'commands');
}

/** Writes the command files. Returns the names that were created or refreshed. */
export function installSlashCommands(dir: string = commandsDir()): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const name of COMMAND_NAMES) {
    const file = path.join(dir, `${name}.md`);
    const wanted = content(DESCRIPTIONS[name]);
    let existing: string | undefined;
    try {
      existing = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (existing === wanted) continue;
    if (existing !== undefined && !existing.includes(MANAGED_MARKER)) continue;
    fs.writeFileSync(file, wanted);
    written.push(name);
  }
  return written;
}
