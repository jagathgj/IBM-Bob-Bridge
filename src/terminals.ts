import * as vscode from 'vscode';
import { display, timedOut } from './convert';
import type { EventLog } from './events';

const MAX_BUFFER = 200_000;
const ANSI = new RegExp(
  [
    '\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)', // OSC (incl. shell-integration marks)
    '\\u001b\\[[0-?]*[ -/]*[@-~]', // CSI
    '\\u001b[@-Z\\\\-_]', // other 2-char escapes
  ].join('|'),
  'g',
);
export const stripAnsi = (s: string): string => s.replace(ANSI, '').replace(/\r(?!\n)/g, '\n');

interface ExecRec {
  output: string;
  ended: boolean;
  exitCode?: number;
  endP: Promise<void>;
  resolveEnd: () => void;
  pumpP?: Promise<void>;
}

export interface RunResult {
  terminalId: number;
  captured: boolean;
  timedOut?: boolean;
  exitCode?: number;
  output?: string;
  durationMs?: number;
  note?: string;
}

/** Tracks terminals, assigns stable ids and captures command output via shell integration. */
export class TerminalTracker implements vscode.Disposable {
  private nextId = 1;
  private ids = new Map<vscode.Terminal, number>();
  private buffers = new Map<vscode.Terminal, string>();
  private busy = new Map<vscode.Terminal, number>();
  private recs = new WeakMap<vscode.TerminalShellExecution, ExecRec>();
  private subs: vscode.Disposable[] = [];

  constructor(private readonly events: EventLog) {
    for (const t of vscode.window.terminals) this.register(t);
    this.subs.push(
      vscode.window.onDidOpenTerminal((t) => {
        this.events.push('terminal.opened', { id: this.register(t), name: t.name });
      }),
      vscode.window.onDidCloseTerminal((t) => {
        this.events.push('terminal.closed', { id: this.ids.get(t), name: t.name, exitCode: t.exitStatus?.code });
        this.ids.delete(t);
        this.buffers.delete(t);
        this.busy.delete(t);
      }),
      vscode.window.onDidStartTerminalShellExecution((e) => {
        this.register(e.terminal);
        this.busy.set(e.terminal, (this.busy.get(e.terminal) ?? 0) + 1);
        this.pump(e.terminal, e.execution);
      }),
      vscode.window.onDidEndTerminalShellExecution((e) => {
        const rec = this.rec(e.execution);
        rec.exitCode = e.exitCode;
        rec.ended = true;
        rec.resolveEnd();
        this.busy.set(e.terminal, Math.max(0, (this.busy.get(e.terminal) ?? 1) - 1));
        this.events.push('terminal.commandFinished', {
          terminalId: this.ids.get(e.terminal),
          command: e.execution.commandLine.value,
          exitCode: e.exitCode,
        });
      }),
    );
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
  }

  private register(t: vscode.Terminal): number {
    let id = this.ids.get(t);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(t, id);
    }
    return id;
  }

  idOf(t: vscode.Terminal): number {
    return this.register(t);
  }

  isBusy(t: vscode.Terminal): boolean {
    return (this.busy.get(t) ?? 0) > 0;
  }

  resolve(ref: number | string): vscode.Terminal {
    for (const t of vscode.window.terminals) this.register(t);
    if (typeof ref === 'number') {
      for (const [t, id] of this.ids) if (id === ref) return t;
      throw new Error(`No terminal with ID ${ref} was found. Use terminal_list to see open terminals.`);
    }
    const matches = vscode.window.terminals.filter((t) => t.name === ref);
    if (matches.length === 0) throw new Error(`No terminal named "${ref}" was found. Use terminal_list to see open terminals.`);
    return matches[matches.length - 1];
  }

  async describe(t: vscode.Terminal): Promise<Record<string, unknown>> {
    return {
      id: this.idOf(t),
      name: t.name,
      pid: await t.processId,
      active: vscode.window.activeTerminal === t,
      busy: this.isBusy(t),
      exited: t.exitStatus !== undefined,
      exitCode: t.exitStatus?.code,
      shellIntegration: t.shellIntegration !== undefined,
      cwd: t.shellIntegration?.cwd ? display(t.shellIntegration.cwd) : undefined,
    };
  }

  readBuffer(t: vscode.Terminal, maxChars: number): string {
    return stripAnsi(this.buffers.get(t) ?? '').slice(-maxChars);
  }

  private append(t: vscode.Terminal, s: string): void {
    let b = (this.buffers.get(t) ?? '') + s;
    if (b.length > MAX_BUFFER) b = b.slice(-MAX_BUFFER);
    this.buffers.set(t, b);
  }

  private rec(x: vscode.TerminalShellExecution): ExecRec {
    let r = this.recs.get(x);
    if (!r) {
      let resolveEnd!: () => void;
      const endP = new Promise<void>((res) => (resolveEnd = res));
      r = { output: '', ended: false, endP, resolveEnd };
      this.recs.set(x, r);
    }
    return r;
  }

  private pump(t: vscode.Terminal, x: vscode.TerminalShellExecution): Promise<void> {
    const rec = this.rec(x);
    if (rec.pumpP) return rec.pumpP;
    this.append(t, `\n$ ${x.commandLine.value}\n`);
    rec.pumpP = (async () => {
      try {
        for await (const chunk of x.read()) {
          rec.output += chunk;
          this.append(t, chunk);
        }
      } catch {
        /* stream closed with the terminal */
      }
    })();
    return rec.pumpP;
  }

  private async waitShellIntegration(t: vscode.Terminal, ms: number): Promise<vscode.TerminalShellIntegration | undefined> {
    if (t.shellIntegration) return t.shellIntegration;
    let sub: vscode.Disposable | undefined;
    const ready = new Promise<void>((res) => {
      sub = vscode.window.onDidChangeTerminalShellIntegration((e) => {
        if (e.terminal === t) res();
      });
    });
    try {
      await timedOut(ready, ms);
    } finally {
      sub?.dispose();
    }
    return t.shellIntegration;
  }

  async run(t: vscode.Terminal, command: string, timeoutMs: number, maxChars = 100_000): Promise<RunResult> {
    const terminalId = this.idOf(t);
    const si = await this.waitShellIntegration(t, 5000);
    if (!si) {
      t.sendText(command, true);
      return {
        terminalId,
        captured: false,
        note: 'Shell integration is not active in this terminal; the command was sent but output/exit code cannot be captured.',
      };
    }
    const started = Date.now();
    const execution = si.executeCommand(command);
    const rec = this.rec(execution);
    const pumped = this.pump(t, execution);
    const expired = await timedOut(rec.endP, timeoutMs);
    if (!expired) await timedOut(pumped, 1000);
    return {
      terminalId,
      captured: true,
      timedOut: expired,
      exitCode: rec.exitCode,
      output: stripAnsi(rec.output).slice(-maxChars),
      durationMs: Date.now() - started,
      note: expired ? 'Timed out while waiting; the command is still running. Use terminal_read_output to follow it.' : undefined,
    };
  }
}
