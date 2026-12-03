import * as vscode from 'vscode';
import { display, pos, revive, rng, serialize, timedOut, toUri, vscodeRoot } from './convert';
import type { EventLog } from './events';
import type { TerminalTracker } from './terminals';

export interface Ctx {
  terminals: TerminalTracker;
  events: EventLog;
  outputs: Map<string, vscode.OutputChannel>;
}

type Args = Record<string, any>; // validated by zod against toolDefs before dispatch
type Handler = (a: Args, ctx: Ctx) => Promise<unknown> | unknown;

const SEVERITY = ['error', 'warning', 'information', 'hint'] as const;
const sevName = (s: vscode.DiagnosticSeverity): string => SEVERITY[s] ?? String(s);

function folderOf(resource?: string): vscode.WorkspaceFolder | undefined {
  return resource ? vscode.workspace.getWorkspaceFolder(toUri(resource)) : vscode.workspace.workspaceFolders?.[0];
}

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64');

async function visibleEditorFor(uri: vscode.Uri, opts?: vscode.TextDocumentShowOptions): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(uri);
  return vscode.window.showTextDocument(doc, opts);
}

function describeEditor(e: vscode.TextEditor | undefined): unknown {
  if (!e) return null;
  return {
    path: display(e.document.uri),
    languageId: e.document.languageId,
    isDirty: e.document.isDirty,
    lineCount: e.document.lineCount,
    selections: e.selections.map((s) => ({
      start: serialize(s.start),
      end: serialize(s.end),
      text: e.document.getText(s).slice(0, 20000),
    })),
    visibleRanges: e.visibleRanges.map((r) => serialize(r)),
  };
}

function toKind(k: vscode.SymbolKind): string {
  return vscode.SymbolKind[k] ?? String(k);
}

function flattenSymbols(list: any[], out: unknown[] = [], parent?: string): unknown[] {
  for (const s of list ?? []) {
    out.push({
      name: s.name,
      kind: toKind(s.kind),
      container: parent ?? s.containerName,
      range: serialize(s.range ?? s.location?.range),
      path: s.location?.uri ? display(s.location.uri) : undefined,
    });
    if (s.children?.length) flattenSymbols(s.children, out, s.name);
  }
  return out;
}

function simplifyLocations(res: any): unknown {
  const arr = Array.isArray(res) ? res : res ? [res] : [];
  return arr.map((l: any) => ({
    path: display(l.uri ?? l.targetUri),
    range: serialize(l.range ?? l.targetSelectionRange ?? l.targetRange),
  }));
}

async function pickWithTimeout<T>(p: Thenable<T>, ms: number, token: vscode.CancellationTokenSource): Promise<T | undefined> {
  const wrapped = Promise.resolve(p);
  if (await timedOut(wrapped, ms)) {
    token.cancel();
    return undefined;
  }
  return wrapped;
}

export const handlers: Record<string, Handler> = {
  // ---------------------------------------------------------------- terminal
  async terminal_list(_a, ctx) {
    return Promise.all(vscode.window.terminals.map((t) => ctx.terminals.describe(t)));
  },

  async terminal_create(a, ctx) {
    const t = vscode.window.createTerminal({
      name: a.name ?? 'Bob',
      cwd: a.cwd ? toUri(a.cwd) : undefined,
      shellPath: a.shellPath,
      shellArgs: a.shellArgs,
      env: a.env,
    });
    if (a.show) t.show(true);
    return ctx.terminals.describe(t);
  },

  async terminal_run(a, ctx) {
    let t: vscode.Terminal;
    if (a.terminal !== undefined) {
      t = ctx.terminals.resolve(a.terminal);
      if (ctx.terminals.isBusy(t)) {
        throw new Error('The terminal is running another command. Specify a different terminal, or use terminal_send_text.');
      }
    } else {
      t = vscode.window.createTerminal({ name: 'Bob', cwd: a.cwd ? toUri(a.cwd) : undefined });
    }
    if (a.show) t.show(true);
    return ctx.terminals.run(t, a.command, a.timeoutMs);
  },

  terminal_send_text(a, ctx) {
    const t = ctx.terminals.resolve(a.terminal);
    t.sendText(a.text, a.addNewLine);
    return { ok: true, terminalId: ctx.terminals.idOf(t) };
  },

  terminal_read_output(a, ctx) {
    const t = ctx.terminals.resolve(a.terminal);
    return {
      terminalId: ctx.terminals.idOf(t),
      busy: ctx.terminals.isBusy(t),
      output: ctx.terminals.readBuffer(t, a.maxChars),
    };
  },

  terminal_control(a, ctx) {
    const t = ctx.terminals.resolve(a.terminal);
    if (a.action === 'show') t.show();
    else if (a.action === 'hide') t.hide();
    else t.dispose();
    return { ok: true };
  },

  // ----------------------------------------------------------------- editors
  editor_active: () => describeEditor(vscode.window.activeTextEditor),

  editor_tabs() {
    return vscode.window.tabGroups.all.flatMap((g) =>
      g.tabs.map((t) => {
        const input = t.input as { uri?: vscode.Uri } | undefined;
        return {
          group: g.viewColumn,
          label: t.label,
          path: input?.uri ? display(input.uri) : undefined,
          isActive: t.isActive,
          isDirty: t.isDirty,
          isPinned: t.isPinned,
          isPreview: t.isPreview,
        };
      }),
    );
  },

  async document_open(a) {
    const e = await visibleEditorFor(toUri(a.path), {
      preview: a.preview,
      preserveFocus: a.preserveFocus,
      selection: a.selection ? rng(a.selection) : undefined,
    });
    return describeEditor(e);
  },

  async document_read(a) {
    const doc = await vscode.workspace.openTextDocument(toUri(a.path));
    const text = doc.getText(a.range ? rng(a.range) : undefined);
    return {
      path: display(doc.uri),
      languageId: doc.languageId,
      isDirty: doc.isDirty,
      lineCount: doc.lineCount,
      truncated: text.length > a.maxChars,
      text: text.slice(0, a.maxChars),
    };
  },

  async document_edit(a) {
    const uri = toUri(a.path);
    const we = new vscode.WorkspaceEdit();
    for (const e of a.edits) we.replace(uri, rng(e.range), e.newText);
    const applied = await vscode.workspace.applyEdit(we);
    if (!applied) throw new Error('The edit was rejected. The file might be read-only, or an edit range is outside the document.');
    let saved = false;
    if (a.save) {
      const doc = await vscode.workspace.openTextDocument(uri);
      saved = await doc.save();
    }
    return { applied, saved };
  },

  async document_save(a) {
    if (!a.path) return { saved: await vscode.workspace.saveAll(false) };
    const doc = await vscode.workspace.openTextDocument(toUri(a.path));
    return { saved: await doc.save() };
  },

  async document_close(a) {
    const uri = toUri(a.path).toString();
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => (t.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === uri);
    const closed = await vscode.window.tabGroups.close(tabs);
    return { closed, tabs: tabs.length };
  },

  async editor_set_selection(a) {
    const e = await visibleEditorFor(toUri(a.path));
    e.selections = a.selections.map((r: any) => new vscode.Selection(pos(r.start), pos(r.end)));
    e.revealRange(rng(a.selections[0]), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    return describeEditor(e);
  },

  // --------------------------------------------------------------- workspace
  workspace_info() {
    return {
      name: vscode.workspace.name,
      workspaceFile: vscode.workspace.workspaceFile ? display(vscode.workspace.workspaceFile) : null,
      folders: (vscode.workspace.workspaceFolders ?? []).map((f) => ({ name: f.name, path: display(f.uri), index: f.index })),
      isTrusted: vscode.workspace.isTrusted,
      appName: vscode.env.appName,
      version: vscode.version,
    };
  },

  async workspace_find_files(a) {
    const uris = await vscode.workspace.findFiles(a.include, a.exclude, a.maxResults);
    return uris.map(display);
  },

  async fs_read(a) {
    const uri = toUri(a.path);
    const st = await vscode.workspace.fs.stat(uri);
    if (st.size > a.maxBytes) throw new Error(`The file is ${st.size} bytes, which exceeds maxBytes (${a.maxBytes}).`);
    const bytes = await vscode.workspace.fs.readFile(uri);
    return { path: display(uri), size: bytes.byteLength, encoding: a.encoding, content: a.encoding === 'base64' ? b64(bytes) : Buffer.from(bytes).toString('utf8') };
  },

  async fs_write(a) {
    const uri = toUri(a.path);
    const parent = vscode.Uri.joinPath(uri, '..');
    await vscode.workspace.fs.createDirectory(parent);
    const data = a.encoding === 'base64' ? Buffer.from(a.content, 'base64') : Buffer.from(a.content, 'utf8');
    await vscode.workspace.fs.writeFile(uri, data);
    return { path: display(uri), bytes: data.byteLength };
  },

  async fs_list(a) {
    const entries = await vscode.workspace.fs.readDirectory(toUri(a.path));
    return entries.map(([name, type]) => ({
      name,
      type: type & vscode.FileType.Directory ? 'directory' : type & vscode.FileType.SymbolicLink ? 'symlink' : 'file',
    }));
  },

  async fs_stat(a) {
    const st = await vscode.workspace.fs.stat(toUri(a.path));
    return {
      type: st.type & vscode.FileType.Directory ? 'directory' : st.type & vscode.FileType.SymbolicLink ? 'symlink' : 'file',
      size: st.size,
      ctime: new Date(st.ctime).toISOString(),
      mtime: new Date(st.mtime).toISOString(),
    };
  },

  async fs_mkdir(a) {
    await vscode.workspace.fs.createDirectory(toUri(a.path));
    return { ok: true };
  },

  async fs_delete(a) {
    await vscode.workspace.fs.delete(toUri(a.path), { recursive: a.recursive, useTrash: a.useTrash });
    return { ok: true };
  },

  async fs_rename(a) {
    const opts = { overwrite: a.overwrite };
    if (a.copy) await vscode.workspace.fs.copy(toUri(a.from), toUri(a.to), opts);
    else await vscode.workspace.fs.rename(toUri(a.from), toUri(a.to), opts);
    return { ok: true };
  },

  // --------------------------------------------------------------- languages
  diagnostics_get(a) {
    const max = SEVERITY.indexOf(a.minSeverity);
    const pairs: [vscode.Uri, readonly vscode.Diagnostic[]][] = a.path
      ? [[toUri(a.path), vscode.languages.getDiagnostics(toUri(a.path))]]
      : vscode.languages.getDiagnostics();
    const out: unknown[] = [];
    for (const [uri, diags] of pairs) {
      for (const d of diags) {
        if (d.severity > max) continue;
        out.push({
          path: display(uri),
          severity: sevName(d.severity),
          message: d.message,
          source: d.source,
          code: typeof d.code === 'object' ? d.code.value : d.code,
          range: serialize(d.range),
        });
      }
    }
    return { total: out.length, diagnostics: out.slice(0, a.maxResults) };
  },

  async language_provider(a) {
    const needsDoc = a.kind !== 'workspaceSymbols';
    if (needsDoc && !a.path) throw new Error(`"path" is required when kind is "${a.kind}".`);
    const uri = a.path ? toUri(a.path) : undefined;
    const needsPos = ['definition', 'typeDefinition', 'implementation', 'declaration', 'references', 'hover', 'completions', 'signatureHelp'];
    if (needsPos.includes(a.kind) && !a.position) throw new Error(`"position" is required when kind is "${a.kind}".`);
    if (uri) await vscode.workspace.openTextDocument(uri); // make sure language servers know the document
    const p = a.position ? pos(a.position) : undefined;
    const cmd = <T>(c: string, ...args: unknown[]): Promise<T> => Promise.resolve(vscode.commands.executeCommand<T>(c, ...args));
    const cap = (l: unknown[]): unknown[] => l.slice(0, a.maxResults);

    switch (a.kind) {
      case 'definition':
        return cap(simplifyLocations(await cmd('vscode.executeDefinitionProvider', uri, p)) as unknown[]);
      case 'typeDefinition':
        return cap(simplifyLocations(await cmd('vscode.executeTypeDefinitionProvider', uri, p)) as unknown[]);
      case 'implementation':
        return cap(simplifyLocations(await cmd('vscode.executeImplementationProvider', uri, p)) as unknown[]);
      case 'declaration':
        return cap(simplifyLocations(await cmd('vscode.executeDeclarationProvider', uri, p)) as unknown[]);
      case 'references':
        return cap(simplifyLocations(await cmd('vscode.executeReferenceProvider', uri, p)) as unknown[]);
      case 'hover': {
        const hs = (await cmd<vscode.Hover[]>('vscode.executeHoverProvider', uri, p)) ?? [];
        return hs.map((h) => ({
          range: serialize(h.range),
          contents: h.contents.map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : '')),
        }));
      }
      case 'documentSymbols':
        return cap(flattenSymbols((await cmd<any[]>('vscode.executeDocumentSymbolProvider', uri)) ?? []));
      case 'workspaceSymbols':
        return cap(flattenSymbols((await cmd<any[]>('vscode.executeWorkspaceSymbolProvider', a.query ?? '')) ?? []));
      case 'completions': {
        const list = await cmd<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, p);
        return cap(
          (list?.items ?? []).map((i) => ({
            label: typeof i.label === 'string' ? i.label : i.label.label,
            kind: i.kind !== undefined ? vscode.CompletionItemKind[i.kind] : undefined,
            detail: i.detail,
            insertText: typeof i.insertText === 'string' ? i.insertText : i.insertText?.value,
          })),
        );
      }
      case 'signatureHelp': {
        const h = await cmd<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', uri, p);
        return serialize(h);
      }
      case 'codeActions': {
        if (!a.range) throw new Error('"range" is required when kind is "codeActions".');
        const acts = (await cmd<any[]>('vscode.executeCodeActionProvider', uri, rng(a.range))) ?? [];
        return cap(acts.map((x) => ({ title: x.title, kind: x.kind?.value, isPreferred: x.isPreferred, command: x.command?.command })));
      }
      case 'format': {
        const doc = await vscode.workspace.openTextDocument(uri!);
        const edits =
          (await cmd<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', uri, {
            tabSize: 2,
            insertSpaces: true,
          })) ?? [];
        return { languageId: doc.languageId, edits: cap(edits.map((e) => ({ range: serialize(e.range), newText: e.newText }))) };
      }
    }
    throw new Error(`Unknown kind "${a.kind}".`);
  },

  // ---------------------------------------------------------------- commands
  async command_execute(a) {
    const result = await vscode.commands.executeCommand(a.command, ...(a.args as unknown[]).map(revive));
    return serialize(result) ?? null;
  },

  async command_list(a) {
    const all = await vscode.commands.getCommands(!a.includeInternal);
    const f = a.filter?.toLowerCase();
    const list = f ? all.filter((c) => c.toLowerCase().includes(f)) : all;
    return { total: list.length, commands: list.slice(0, a.maxResults) };
  },

  // ----------------------------------------------------------- configuration
  config_get(a) {
    const scope = a.resource ? toUri(a.resource) : undefined;
    if (a.key) {
      const section = a.key.includes('.') ? a.key.slice(0, a.key.lastIndexOf('.')) : undefined;
      const leaf = a.key.includes('.') ? a.key.slice(a.key.lastIndexOf('.') + 1) : a.key;
      return serialize(vscode.workspace.getConfiguration(section, scope).inspect(leaf));
    }
    return serialize(vscode.workspace.getConfiguration(a.section, scope));
  },

  async config_update(a) {
    const section = a.key.includes('.') ? a.key.slice(0, a.key.lastIndexOf('.')) : undefined;
    const leaf = a.key.includes('.') ? a.key.slice(a.key.lastIndexOf('.') + 1) : a.key;
    const target =
      a.target === 'global'
        ? vscode.ConfigurationTarget.Global
        : a.target === 'workspaceFolder'
          ? vscode.ConfigurationTarget.WorkspaceFolder
          : vscode.ConfigurationTarget.Workspace;
    const scope = target === vscode.ConfigurationTarget.WorkspaceFolder ? folderOf(a.resource)?.uri : undefined;
    await vscode.workspace.getConfiguration(section, scope).update(leaf, a.value === null ? undefined : a.value, target);
    return { ok: true };
  },

  // ---------------------------------------------------------------------- UI
  async window_message(a) {
    const fn =
      a.level === 'error' ? vscode.window.showErrorMessage : a.level === 'warning' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const items: string[] = a.items ?? [];
    const p = fn(a.message, { modal: a.modal }, ...items);
    if (items.length === 0) return { shown: true };
    const picked = await timedOut(Promise.resolve(p), 60000).then(async (to) => (to ? undefined : p));
    return { picked: picked ?? null };
  },

  async window_input_box(a) {
    const src = new vscode.CancellationTokenSource();
    const v = await pickWithTimeout(
      vscode.window.showInputBox({ prompt: a.prompt, placeHolder: a.placeHolder, value: a.value, password: a.password, ignoreFocusOut: true }, src.token),
      a.timeoutMs,
      src,
    );
    src.dispose();
    return { value: v ?? null };
  },

  async window_quick_pick(a) {
    const src = new vscode.CancellationTokenSource();
    const v = await pickWithTimeout(
      vscode.window.showQuickPick(a.items as string[], { placeHolder: a.placeHolder, canPickMany: a.canPickMany, ignoreFocusOut: true }, src.token) as Thenable<
        string | string[] | undefined
      >,
      a.timeoutMs,
      src,
    );
    src.dispose();
    return { picked: v ?? null };
  },

  output_channel_write(a, ctx) {
    let ch = ctx.outputs.get(a.name);
    if (!ch) {
      ch = vscode.window.createOutputChannel(a.name);
      ctx.outputs.set(a.name, ch);
    }
    ch.appendLine(a.text);
    if (a.show) ch.show(true);
    return { ok: true };
  },

  status_bar_message(a) {
    vscode.window.setStatusBarMessage(a.text, a.timeoutMs);
    return { ok: true };
  },

  clipboard_read: async () => ({ text: await vscode.env.clipboard.readText() }),

  async clipboard_write(a) {
    await vscode.env.clipboard.writeText(a.text);
    return { ok: true };
  },

  async open_external(a) {
    if (!/^https?:\/\//i.test(a.url)) throw new Error('Only http and https URLs are allowed.');
    return { opened: await vscode.env.openExternal(vscode.Uri.parse(a.url, true)) };
  },

  // ---------------------------------------------------- environment & others
  env_info() {
    return {
      appName: vscode.env.appName,
      appHost: vscode.env.appHost,
      appRoot: vscode.env.appRoot,
      vscodeVersion: vscode.version,
      uiKind: vscode.UIKind[vscode.env.uiKind],
      language: vscode.env.language,
      shell: vscode.env.shell,
      remoteName: vscode.env.remoteName ?? null,
      machineId: undefined,
      platform: process.platform,
      arch: process.arch,
    };
  },

  extensions_list(a) {
    const f = a.filter?.toLowerCase();
    return vscode.extensions.all
      .filter((e) => a.includeBuiltin || !e.packageJSON?.isBuiltin)
      .filter((e) => !f || e.id.toLowerCase().includes(f))
      .map((e) => ({ id: e.id, version: e.packageJSON?.version, active: e.isActive, builtin: !!e.packageJSON?.isBuiltin }));
  },

  async tasks_list(a) {
    const tasks = await vscode.tasks.fetchTasks(a.type ? { type: a.type } : undefined);
    return {
      available: tasks.map((t) => ({ name: t.name, source: t.source, type: t.definition.type, group: t.group?.id })),
      running: vscode.tasks.taskExecutions.map((x) => ({ name: x.task.name, source: x.task.source })),
    };
  },

  async tasks_run(a) {
    const tasks = await vscode.tasks.fetchTasks();
    const t = tasks.find((x) => x.name === a.name && (!a.source || x.source === a.source));
    if (!t) throw new Error(`Task "${a.name}" was not found. Use tasks_list to see available tasks.`);
    const exec = await vscode.tasks.executeTask(t);
    return { started: exec.task.name };
  },

  tasks_terminate(a) {
    const list = vscode.tasks.taskExecutions.filter((x) => !a.name || x.task.name === a.name);
    list.forEach((x) => x.terminate());
    return { terminated: list.length };
  },

  // --------------------------------------------------------------- debugging
  debug_state() {
    const s = (x: vscode.DebugSession | undefined) => (x ? { id: x.id, name: x.name, type: x.type, configuration: serialize(x.configuration, 3) } : null);
    return {
      active: s(vscode.debug.activeDebugSession),
      breakpoints: vscode.debug.breakpoints.map((b) => ({
        type: b instanceof vscode.SourceBreakpoint ? 'source' : b instanceof vscode.FunctionBreakpoint ? 'function' : 'other',
        enabled: b.enabled,
        condition: b.condition,
        path: b instanceof vscode.SourceBreakpoint ? display(b.location.uri) : undefined,
        line: b instanceof vscode.SourceBreakpoint ? b.location.range.start.line : undefined,
        functionName: b instanceof vscode.FunctionBreakpoint ? b.functionName : undefined,
      })),
    };
  },

  async debug_start(a) {
    const folder = folderOf(a.folder);
    const ok = await vscode.debug.startDebugging(folder, a.configuration);
    return { started: ok };
  },

  async debug_stop(a) {
    const session = a.sessionId ? undefined : vscode.debug.activeDebugSession;
    if (a.sessionId) throw new Error('The VS Code API cannot stop a session by ID. Omit sessionId to stop the active session.');
    await vscode.debug.stopDebugging(session);
    return { ok: true };
  },

  async debug_request(a) {
    const s = vscode.debug.activeDebugSession;
    if (!s || (a.sessionId && s.id !== a.sessionId)) throw new Error('No matching active debug session was found.');
    return serialize(await s.customRequest(a.command, a.args), 8);
  },

  debug_breakpoints(a) {
    const uri = toUri(a.path);
    const loc = new vscode.Location(uri, new vscode.Position(a.line, 0));
    if (a.action === 'add') {
      vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(loc, true, a.condition)]);
    } else {
      const found = vscode.debug.breakpoints.filter(
        (b) => b instanceof vscode.SourceBreakpoint && b.location.uri.toString() === uri.toString() && b.location.range.start.line === a.line,
      );
      vscode.debug.removeBreakpoints(found);
    }
    return { ok: true };
  },

  // --------------------------------------------------------- generic access
  async vscode_api(a) {
    const parts = (a.path as string).split('.').filter(Boolean);
    if (parts.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p))) throw new Error('The path contains a segment that is not allowed.');
    let parent: any = undefined;
    let cur: any = vscodeRoot;
    for (const p of parts) {
      if (cur === null || cur === undefined) throw new Error(`Cannot read "${p}" of ${String(cur)}`);
      parent = cur;
      cur = cur[p];
    }
    if (typeof cur === 'function') {
      const args = ((a.args as unknown[]) ?? []).map(revive);
      const isClass = /^class\s/.test(Function.prototype.toString.call(cur));
      const out = isClass ? new cur(...args) : await cur.apply(parent, args);
      return serialize(out) ?? null;
    }
    return serialize(cur) ?? null;
  },

  vscode_api_describe(a) {
    const parts = (a.path as string).split('.').filter(Boolean);
    let cur: any = vscodeRoot;
    for (const p of parts) {
      if (cur === null || cur === undefined) throw new Error(`Cannot read "${p}"`);
      cur = cur[p];
    }
    if (cur === null || cur === undefined || (typeof cur !== 'object' && typeof cur !== 'function')) {
      return { path: a.path, kind: typeof cur, value: serialize(cur) ?? null };
    }
    const names = new Set<string>(Object.getOwnPropertyNames(cur));
    let proto = Object.getPrototypeOf(cur);
    while (proto && proto !== Object.prototype && proto !== Function.prototype) {
      Object.getOwnPropertyNames(proto).forEach((n) => names.add(n));
      proto = Object.getPrototypeOf(proto);
    }
    const members = [...names]
      .filter((n) => !n.startsWith('_') && n !== 'constructor' && !['length', 'name', 'prototype', 'caller', 'arguments'].includes(n))
      .sort()
      .map((n) => {
        let kind: string;
        try {
          const v = cur[n];
          kind = typeof v === 'function' ? (/^class\s/.test(Function.prototype.toString.call(v)) ? 'class' : 'function') : v && typeof v === 'object' ? 'object' : typeof v;
        } catch {
          kind = 'getter-error';
        }
        return { name: n, kind };
      });
    return { path: a.path, members };
  },

  events_poll(a, ctx) {
    return ctx.events.since(a.since, a.limit);
  },
};

