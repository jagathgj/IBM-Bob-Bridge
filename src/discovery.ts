/**
 * Instance discovery shared by the extension (writer) and the MCP shim (reader).
 * Must NOT import 'vscode'.
 *
 * Each VS Code/Bob window runs its own extension host, so each window registers one
 * file in <home>/instances/<pid>.json (directory 0700, file 0600 — it contains the token).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface InstanceInfo {
  pid: number;
  port: number;
  token: string;
  workspaceFolders: string[];
  appName: string;
  startedAt: number;
}

export function bridgeHome(): string {
  return process.env.IBM_BOB_BRIDGE_HOME || path.join(os.homedir(), '.bob', 'ibm-bob-bridge');
}

export function instancesDir(): string {
  return path.join(bridgeHome(), 'instances');
}

export function writeInstance(info: InstanceInfo): string {
  const dir = instancesDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${info.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(info), { mode: 0o600 });
  return file;
}

export function removeInstance(pid: number): void {
  try {
    fs.rmSync(path.join(instancesDir(), `${pid}.json`), { force: true });
  } catch {
    /* best effort */
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function listInstances(): InstanceInfo[] {
  let names: string[];
  try {
    names = fs.readdirSync(instancesDir());
  } catch {
    return [];
  }
  const out: InstanceInfo[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const file = path.join(instancesDir(), n);
    try {
      const info = JSON.parse(fs.readFileSync(file, 'utf8')) as InstanceInfo;
      if (isAlive(info.pid)) out.push(info);
      else fs.rmSync(file, { force: true }); // stale file from a crashed window
    } catch {
      /* ignore unreadable entries */
    }
  }
  return out;
}

function within(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Choose which window to talk to: the one whose workspace folder contains `hint`
 * (deepest match wins); otherwise the most recently started window.
 */
export function pickInstance(hint: string | undefined, all = listInstances()): InstanceInfo | undefined {
  if (all.length === 0) return undefined;
  if (hint) {
    let best: { inst: InstanceInfo; depth: number } | undefined;
    for (const inst of all) {
      for (const f of inst.workspaceFolders) {
        if (within(hint, f) && (!best || f.length > best.depth)) best = { inst, depth: f.length };
      }
    }
    if (best) return best.inst;
  }
  return [...all].sort((a, b) => b.startedAt - a.startedAt)[0];
}
