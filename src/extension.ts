import * as vscode from 'vscode';
import { display } from './convert';
import { InstanceInfo, removeInstance, writeInstance } from './discovery';
import { EventLog } from './events';
import { mcpSettingsPath, registerServer, serverEntry } from './register';
import { installSlashCommands } from './slashCommands';
import { startServer, RunningServer } from './server';
import { TerminalTracker } from './terminals';
import { Ctx, handlers } from './tools';

let running: RunningServer | undefined;
let instance: InstanceInfo | undefined;

function folders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

function publish(): void {
  if (!running) return;
  instance = {
    pid: process.pid,
    port: running.port,
    token: running.token,
    workspaceFolders: folders(),
    appName: vscode.env.appName,
    startedAt: instance?.startedAt ?? Date.now(),
  };
  writeInstance(instance);
}

function mcpConfig(ctx: vscode.ExtensionContext): unknown {
  return { mcpServers: { 'ibm-bob-bridge': serverEntry(ctx.extensionPath) } };
}

/**
 * Connects Bob to this extension: writes the MCP server entry and the /bridge slash commands.
 * Runs on every start, so it also repairs the entry after an extension or Bob update, and it is a no-op
 * when nothing changed. When `announce` is true, the result is always reported (explicit command use).
 */
function setup(ctx: vscode.ExtensionContext, log: vscode.OutputChannel, announce: boolean): void {
  try {
    const result = registerServer(mcpSettingsPath(), ctx.extensionPath);
    const commands = installSlashCommands();
    log.appendLine(`MCP server entry: ${result}. Slash commands written: ${commands.length ? commands.join(', ') : 'none'}.`);
    if (result !== 'unchanged' || commands.length > 0) {
      void vscode.window.showInformationMessage('IBM Bob Bridge is ready. In a new Bob chat, type /bridge to use it.');
    } else if (announce) {
      void vscode.window.showInformationMessage('IBM Bob Bridge is already set up. In a Bob chat, type /bridge to use it.');
    }
  } catch (e) {
    const msg = `IBM Bob Bridge could not complete setup. ${e instanceof Error ? e.message : String(e)}`;
    log.appendLine(msg);
    void vscode.window.showErrorMessage(msg);
  }
}

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('IBM Bob Bridge');
  const events = new EventLog();
  const terminals = new TerminalTracker(events);
  const tctx: Ctx = { terminals, events, outputs: new Map() };
  ctx.subscriptions.push(log, terminals, { dispose: () => tctx.outputs.forEach((c) => c.dispose()) });

  // ---- event capture for events_poll
  ctx.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((d) => events.push('document.saved', { path: display(d.uri) })),
    vscode.window.onDidChangeActiveTextEditor((e) => events.push('editor.activeChanged', { path: e ? display(e.document.uri) : null })),
    vscode.languages.onDidChangeDiagnostics((e) => events.push('diagnostics.changed', { paths: e.uris.slice(0, 50).map(display) })),
    vscode.workspace.onDidCreateFiles((e) => events.push('files.created', { paths: e.files.map(display) })),
    vscode.workspace.onDidDeleteFiles((e) => events.push('files.deleted', { paths: e.files.map(display) })),
    vscode.workspace.onDidRenameFiles((e) => events.push('files.renamed', { files: e.files.map((f) => ({ from: display(f.oldUri), to: display(f.newUri) })) })),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      events.push('workspace.foldersChanged', { folders: folders() });
      publish();
    }),
    vscode.tasks.onDidStartTask((e) => events.push('task.started', { name: e.execution.task.name })),
    vscode.tasks.onDidEndTask((e) => events.push('task.ended', { name: e.execution.task.name })),
    vscode.tasks.onDidEndTaskProcess((e) => events.push('task.processEnded', { name: e.execution.task.name, exitCode: e.exitCode })),
    vscode.debug.onDidStartDebugSession((s) => events.push('debug.started', { id: s.id, name: s.name })),
    vscode.debug.onDidTerminateDebugSession((s) => events.push('debug.terminated', { id: s.id, name: s.name })),
  );

  // ---- server
  const port = vscode.workspace.getConfiguration('ibmBobBridge').get<number>('port', 0);
  try {
    running = await startServer(
      async (name, args) => {
        const h = handlers[name];
        if (!h) throw new Error(`The tool "${name}" is not implemented.`);
        return h(args, tctx);
      },
      port,
      (e, tool) => log.appendLine(`[${tool}] ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`),
    );
  } catch (e) {
    void vscode.window.showErrorMessage(`IBM Bob Bridge could not start. ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  publish();
  log.appendLine(`Listening on 127.0.0.1:${running.port}`);
  ctx.subscriptions.push({
    dispose: () => {
      removeInstance(process.pid);
      void running?.close();
      running = undefined;
    },
  });

  // ---- commands
  ctx.subscriptions.push(
    vscode.commands.registerCommand('ibmBobBridge.register', () => setup(ctx, log, true)),
    vscode.commands.registerCommand('ibmBobBridge.showConnectionInfo', () => {
      void vscode.window.showInformationMessage(`IBM Bob Bridge is listening on 127.0.0.1:${running?.port}. The access token is stored in ~/.bob/ibm-bob-bridge/instances with owner-only permissions.`);
    }),
    vscode.commands.registerCommand('ibmBobBridge.copyMcpConfig', async () => {
      const text = JSON.stringify(mcpConfig(ctx), null, 2);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.showInformationMessage('The MCP server configuration was copied to the clipboard. Paste it into ~/.bob/settings/mcp.json or .bob/mcp.json.');
    }),
  );

  setup(ctx, log, false);
}

export function deactivate(): void {
  removeInstance(process.pid);
  void running?.close();
  running = undefined;
}
