/**
 * Tool definitions shared by the extension (validation + dispatch) and the MCP shim
 * (registration). This file must NOT import 'vscode'.
 *
 * Convention: all line/character numbers are 0-based, exactly like the VS Code API.
 */
import { z } from 'zod';

const position = z.object({ line: z.number().int().min(0), character: z.number().int().min(0) });
const range = z.object({ start: position, end: position });
const path = z.string().min(1).describe('Absolute path, file:// URI, other URI, or workspace-relative path');
const terminalRef = z
  .union([z.number().int(), z.string().min(1)])
  .describe('Terminal id (number from terminal_list) or exact terminal name');

export interface ToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  /** true when the tool never changes editor/workspace/system state */
  readOnly: boolean;
}

const def = (name: string, description: string, shape: z.ZodRawShape, readOnly = false): ToolDef => ({
  name,
  description,
  shape,
  readOnly,
});

export const TOOL_DEFS: ToolDef[] = [
  // ---------------------------------------------------------------- terminal
  def('terminal_list', 'List all integrated terminals with their ID, name, process ID, exit status, and shell integration state.', {}, true),
  def(
    'terminal_create',
    'Create an integrated terminal. Returns the terminal ID.',
    {
      name: z.string().optional(),
      cwd: z.string().optional().describe('Working directory'),
      shellPath: z.string().optional().describe('Shell executable. Defaults to the default shell of the user.'),
      shellArgs: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      show: z.boolean().default(true).describe('Show the terminal panel'),
    },
  ),
  def(
    'terminal_run',
    'Run a shell command in a terminal and return its output and exit code. Output capture requires shell integration; without it, the command is sent but its output is not captured. If no terminal is specified, a new terminal is created. If the timeout elapses, the command continues to run; use terminal_read_output to retrieve its output later.',
    {
      command: z.string().min(1),
      terminal: terminalRef.optional(),
      cwd: z.string().optional().describe('Working directory. Used only when a new terminal is created.'),
      timeoutMs: z.number().int().min(100).max(600000).default(30000),
      show: z.boolean().default(true),
    },
  ),
  def(
    'terminal_send_text',
    'Send raw text to a terminal, for example to answer a prompt. To send Ctrl+C, send "\\u0003" with addNewLine set to false.',
    { terminal: terminalRef, text: z.string(), addNewLine: z.boolean().default(true) },
  ),
  def(
    'terminal_read_output',
    'Read the recently captured output of a terminal, with ANSI escape sequences removed. Only output produced while shell integration was active is captured.',
    { terminal: terminalRef, maxChars: z.number().int().min(1).max(500000).default(20000) },
    true,
  ),
  def(
    'terminal_control',
    'Show, hide, or dispose (close) a terminal.',
    { terminal: terminalRef, action: z.enum(['show', 'hide', 'dispose']) },
  ),

  // ----------------------------------------------------------------- editors
  def('editor_active', 'Describe the active text editor, including its file, language, selections, selected text, and visible ranges.', {}, true),
  def('editor_tabs', 'List all open editor tabs across all editor groups, with label, path, and dirty, pinned, and active state.', {}, true),
  def(
    'document_open',
    'Open a file in an editor. Optionally select a range.',
    {
      path,
      preview: z.boolean().default(false),
      preserveFocus: z.boolean().default(false),
      selection: range.optional(),
    },
  ),
  def(
    'document_read',
    'Read a document as it appears in the editor, including unsaved changes. Optionally limit the result to a range.',
    { path, range: range.optional(), maxChars: z.number().int().min(1).max(2000000).default(200000) },
    true,
  ),
  def(
    'document_edit',
    'Apply text edits to a document through the editor. The edits are applied as a single undoable operation and respect open buffers.',
    {
      path,
      edits: z.array(z.object({ range, newText: z.string() })).min(1),
      save: z.boolean().default(false),
    },
  ),
  def('document_save', 'Save a document. If path is omitted, saves all documents with unsaved changes.', { path: path.optional() }),
  def('document_close', 'Close the editor tabs that show the specified file.', { path }),
  def(
    'editor_set_selection',
    'Open a file, set the cursor position or selections, and scroll them into view.',
    { path, selections: z.array(range).min(1) },
  ),

  // --------------------------------------------------------------- workspace
  def('workspace_info', 'Get the workspace name, folders, workspace file, trust state, and a summary of the environment.', {}, true),
  def(
    'workspace_find_files',
    'Find files in the workspace by glob pattern.',
    {
      include: z.string().min(1).describe('Glob pattern, for example "**/*.ts"'),
      exclude: z.string().optional().describe('Glob pattern to exclude. If omitted, the files.exclude setting applies.'),
      maxResults: z.number().int().min(1).max(5000).default(200),
    },
    true,
  ),
  def(
    'fs_read',
    'Read a file through the workspace file system API. Works with remote and virtual file systems.',
    {
      path,
      encoding: z.enum(['utf8', 'base64']).default('utf8'),
      maxBytes: z.number().int().min(1).max(10000000).default(2000000),
    },
    true,
  ),
  def(
    'fs_write',
    'Write a file through the workspace file system API. Creates parent directories as needed and overwrites existing content.',
    { path, content: z.string(), encoding: z.enum(['utf8', 'base64']).default('utf8') },
  ),
  def('fs_list', 'List the contents of a directory, with the name and type of each entry.', { path }, true),
  def('fs_stat', 'Get the type, size, creation time, and modification time of a file or directory.', { path }, true),
  def('fs_mkdir', 'Create a directory, including any missing parent directories.', { path }),
  def(
    'fs_delete',
    'Delete a file or directory. By default, the item is moved to the trash.',
    { path, recursive: z.boolean().default(false), useTrash: z.boolean().default(true) },
  ),
  def(
    'fs_rename',
    'Rename or move a file or directory. If copy is true, copy it instead.',
    { from: path, to: path, overwrite: z.boolean().default(false), copy: z.boolean().default(false) },
  ),

  // --------------------------------------------------------------- languages
  def(
    'diagnostics_get',
    'Get diagnostics (errors, warnings, information, and hints) for a file. If path is omitted, returns diagnostics for the entire workspace.',
    {
      path: path.optional(),
      minSeverity: z.enum(['error', 'warning', 'information', 'hint']).default('hint'),
      maxResults: z.number().int().min(1).max(2000).default(500),
    },
    true,
  ),
  def(
    'language_provider',
    'Query language features through the built-in language providers. Supported kinds: definition, typeDefinition, implementation, declaration, references, hover, documentSymbols, workspaceSymbols (requires query), completions, signatureHelp, codeActions (requires range), and format. The format kind returns the edits without applying them.',
    {
      kind: z.enum([
        'definition',
        'typeDefinition',
        'implementation',
        'declaration',
        'references',
        'hover',
        'documentSymbols',
        'workspaceSymbols',
        'completions',
        'signatureHelp',
        'codeActions',
        'format',
      ]),
      path: path.optional(),
      position: position.optional(),
      range: range.optional(),
      query: z.string().optional(),
      maxResults: z.number().int().min(1).max(1000).default(100),
    },
    true,
  ),

  // ---------------------------------------------------------------- commands
  def(
    'command_execute',
    'Run any registered VS Code command by ID, including commands from extensions. Arguments can use the wrappers {"$uri":"..."}, {"$position":[line,char]}, and {"$range":[startLine,startChar,endLine,endChar]}, which are converted to the matching VS Code types.',
    { command: z.string().min(1), args: z.array(z.unknown()).default([]) },
  ),
  def(
    'command_list',
    'List registered command IDs. Optionally filter by substring.',
    { filter: z.string().optional(), includeInternal: z.boolean().default(false), maxResults: z.number().int().min(1).max(5000).default(500) },
    true,
  ),

  // ----------------------------------------------------------- configuration
  def(
    'config_get',
    'Read a setting. If key is provided, returns the effective value and the default, user, workspace, and folder values.',
    { section: z.string().optional(), key: z.string().optional(), resource: path.optional() },
    true,
  ),
  def(
    'config_update',
    'Update a setting. To remove the setting from the selected scope, set value to null.',
    {
      key: z.string().min(1).describe('Full setting key, for example "editor.fontSize"'),
      value: z.unknown(),
      target: z.enum(['global', 'workspace', 'workspaceFolder']).default('workspace'),
      resource: path.optional(),
    },
  ),

  // ---------------------------------------------------------------------- UI
  def(
    'window_message',
    'Show a notification. If items are provided, waits up to 60 seconds for the user to select one and returns the selection.',
    {
      level: z.enum(['info', 'warning', 'error']).default('info'),
      message: z.string().min(1),
      items: z.array(z.string()).optional(),
      modal: z.boolean().default(false),
    },
  ),
  def(
    'window_input_box',
    'Prompt the user for text input. Waits up to timeoutMs milliseconds.',
    {
      prompt: z.string().optional(),
      placeHolder: z.string().optional(),
      value: z.string().optional(),
      password: z.boolean().default(false),
      timeoutMs: z.number().int().min(1000).max(600000).default(120000),
    },
  ),
  def(
    'window_quick_pick',
    'Prompt the user to select from a list. Waits up to timeoutMs milliseconds.',
    {
      items: z.array(z.string()).min(1),
      placeHolder: z.string().optional(),
      canPickMany: z.boolean().default(false),
      timeoutMs: z.number().int().min(1000).max(600000).default(120000),
    },
  ),
  def(
    'output_channel_write',
    'Append text to a named output channel. The channel is created if it does not exist.',
    { name: z.string().min(1), text: z.string(), show: z.boolean().default(false) },
  ),
  def(
    'status_bar_message',
    'Show a temporary message in the status bar.',
    { text: z.string().min(1), timeoutMs: z.number().int().min(500).max(60000).default(5000) },
  ),
  def('clipboard_read', 'Read the text on the system clipboard.', {}, true),
  def('clipboard_write', 'Write text to the system clipboard.', { text: z.string() }),
  def('open_external', 'Open an http or https URL in the default browser.', { url: z.string().url() }),

  // ---------------------------------------------------- environment & others
  def('env_info', 'Get the application name and version, UI kind, default shell, display language, remote name, and operating system.', {}, true),
  def(
    'extensions_list',
    'List installed extensions with their ID, version, and activation state.',
    { filter: z.string().optional(), includeBuiltin: z.boolean().default(false) },
    true,
  ),
  def('tasks_list', 'List available tasks and the task executions that are currently running.', { type: z.string().optional() }, true),
  def(
    'tasks_run',
    'Run a task by label. Optionally specify the source to disambiguate.',
    { name: z.string().min(1), source: z.string().optional() },
  ),
  def('tasks_terminate', 'Terminate running tasks. If name is omitted, terminates all running tasks.', { name: z.string().optional() }),

  // --------------------------------------------------------------- debugging
  def('debug_state', 'List the debug sessions, the active session, and all breakpoints.', {}, true),
  def(
    'debug_start',
    'Start a debug session from the name of a launch.json configuration or from an inline configuration object.',
    {
      configuration: z.union([z.string(), z.record(z.string(), z.unknown())]),
      folder: path.optional().describe('Workspace folder. Defaults to the first folder.'),
    },
  ),
  def('debug_stop', 'Stop the active debug session.', { sessionId: z.string().optional() }),
  def(
    'debug_request',
    'Send a Debug Adapter Protocol request to a debug session, for example "stackTrace", "evaluate", or "variables".',
    { command: z.string().min(1), args: z.unknown().optional(), sessionId: z.string().optional() },
  ),
  def(
    'debug_breakpoints',
    'Add or remove a line breakpoint. Line numbers are 0-based.',
    { action: z.enum(['add', 'remove']), path, line: z.number().int().min(0), condition: z.string().optional() },
  ),

  // --------------------------------------------------------- generic access
  def(
    'vscode_api',
    'Call or read any member of the `vscode` API namespace by dotted path, for example "window.activeTextEditor.document.fileName", or "workspace.getConfiguration" with args ["editor"]. Functions are called with their parent object as `this`, and promises are awaited. Arguments support the wrappers {"$uri":..}, {"$position":[line,char]}, and {"$range":[startLine,startChar,endLine,endChar]}.',
    { path: z.string().min(1), args: z.array(z.unknown()).optional() },
  ),
  def(
    'vscode_api_describe',
    'List the members of a `vscode` API path, with the kind of each member. Use an empty path for the top-level namespaces, or a path such as "window" or "workspace.fs".',
    { path: z.string().default('') },
    true,
  ),
  def(
    'events_poll',
    'Return buffered editor events that are newer than `since`. Events include file saves, active editor changes, diagnostics changes, terminal lifecycle and command completion, task and debug lifecycle, and file operations. On the next call, pass the returned `lastSeq` as `since`.',
    { since: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(100) },
    true,
  ),
];

export const TOOL_BY_NAME = new Map(TOOL_DEFS.map((t) => [t.name, t]));

export type Position = z.infer<typeof position>;
export type Range = z.infer<typeof range>;
