import * as path from 'node:path';
import * as vscode from 'vscode';

// Dynamic access to the whole API surface for the generic `vscode_api` tool.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const vscodeRoot: Record<string, unknown> = require('vscode');

/** Accepts absolute paths, workspace-relative paths, or any URI string. */
export function toUri(input: string): vscode.Uri {
  // scheme must be >= 2 chars so Windows drive letters ("C:\\x") are not treated as URIs
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(input)) return vscode.Uri.parse(input);
  if (path.isAbsolute(input)) return vscode.Uri.file(input);
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new Error('A relative path was given, but no workspace folder is open. Use an absolute path or open a folder.');
  return vscode.Uri.joinPath(folder.uri, input);
}

/** fsPath for local files, full URI string otherwise. */
export function display(uri: vscode.Uri): string {
  return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}

export const pos = (p: { line: number; character: number }): vscode.Position => new vscode.Position(p.line, p.character);
export const rng = (r: { start: { line: number; character: number }; end: { line: number; character: number } }): vscode.Range =>
  new vscode.Range(pos(r.start), pos(r.end));

/** Turn JSON wrappers ($uri/$position/$range) into real VS Code objects. */
export function revive(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(revive);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.$uri === 'string') return toUri(o.$uri);
    if (Array.isArray(o.$position) && o.$position.length === 2) return new vscode.Position(Number(o.$position[0]), Number(o.$position[1]));
    if (Array.isArray(o.$range) && o.$range.length === 4) {
      const [a, b, c, d] = o.$range.map(Number);
      return new vscode.Range(a, b, c, d);
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = revive(val);
    return out;
  }
  return v;
}

function keysOf(obj: object): string[] {
  const keys = new Set<string>(Object.keys(obj));
  let proto = Object.getPrototypeOf(obj);
  while (proto && proto !== Object.prototype) {
    for (const k of Object.getOwnPropertyNames(proto)) {
      if (k !== 'constructor' && Object.getOwnPropertyDescriptor(proto, k)?.get) keys.add(k);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return [...keys].filter((k) => !k.startsWith('_') && !k.startsWith('#')).slice(0, 200);
}

/** Convert any VS Code value into plain JSON (handles Uri, Range, class getters, cycles). */
export function serialize(value: unknown, maxDepth = 6, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'bigint':
      return String(value);
    case 'function':
    case 'symbol':
      return undefined;
  }
  const obj = value as object;
  if (obj instanceof vscode.Uri) return { $uri: obj.toString(), fsPath: obj.scheme === 'file' ? obj.fsPath : undefined };
  if (obj instanceof vscode.Position) return { line: obj.line, character: obj.character };
  if (obj instanceof vscode.Range) return { start: serialize(obj.start), end: serialize(obj.end) };
  if (obj instanceof Date) return obj.toISOString();
  if (obj instanceof Error) return { name: obj.name, message: obj.message };
  if (obj instanceof Uint8Array) return { $bytes: obj.length };
  if (depth >= maxDepth) return '[max depth]';
  if (seen.has(obj)) return '[circular]';
  seen.add(obj);
  try {
    if (Array.isArray(obj)) return obj.slice(0, 1000).map((x) => serialize(x, maxDepth, depth + 1, seen) ?? null);
    if (obj instanceof Map) return Object.fromEntries([...obj].map(([k, v]) => [String(k), serialize(v, maxDepth, depth + 1, seen)]));
    if (obj instanceof Set) return [...obj].slice(0, 1000).map((x) => serialize(x, maxDepth, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const k of keysOf(obj)) {
      let v: unknown;
      try {
        v = (obj as Record<string, unknown>)[k];
      } catch {
        continue;
      }
      const s = serialize(v, maxDepth, depth + 1, seen);
      if (s !== undefined) out[k] = s;
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Resolves true if `ms` elapsed first, false if the promise settled first. Timer is always cleared. */
export async function timedOut(p: Promise<unknown>, ms: number): Promise<boolean> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p.then(() => false), new Promise<boolean>((r) => (t = setTimeout(() => r(true), ms)))]);
  } finally {
    if (t) clearTimeout(t);
  }
}
