// Registration merges only the ibm-bob-bridge entry into Bob's mcp.json. Run: node --test test/
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-reg-')), 'register.cjs');
await esbuild.build({ entryPoints: [path.join(root, 'src/register.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const { registerServer, getRegistered, SERVER_KEY } = createRequire(import.meta.url)(out);

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-')), 'nested', 'mcp.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('creates the file (and parent dirs) when missing', () => {
  const f = tmpFile();
  assert.equal(registerServer(f, '/ext/a'), 'added');
  assert.deepEqual(read(f).mcpServers[SERVER_KEY].args, ['/ext/a/dist/bridge.js']);
});

test('launches the shim with the running Bob runtime in node mode, not a bare "node"', () => {
  const f = tmpFile();
  registerServer(f, '/ext/a');
  const e = read(f).mcpServers[SERVER_KEY];
  assert.equal(e.command, process.execPath);
  assert.equal(e.env.ELECTRON_RUN_AS_NODE, '1');
});

test('migrates an older entry that used a bare "node" command', () => {
  const f = tmpFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ mcpServers: { [SERVER_KEY]: { command: 'node', args: ['/ext/a/dist/bridge.js'], alwaysAllow: ['editor_active'] } } }));
  assert.equal(registerServer(f, '/ext/a'), 'updated');
  const e = getRegistered(f);
  assert.equal(e.command, process.execPath);
  assert.equal(e.env.ELECTRON_RUN_AS_NODE, '1');
  assert.deepEqual(e.alwaysAllow, ['editor_active']);
});

test('preserves other servers and top-level keys', () => {
  const f = tmpFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ theme: 'x', mcpServers: { other: { command: 'foo', args: [] } } }));
  assert.equal(registerServer(f, '/ext/a'), 'added');
  const c = read(f);
  assert.equal(c.theme, 'x');
  assert.deepEqual(c.mcpServers.other, { command: 'foo', args: [] });
  assert.ok(c.mcpServers[SERVER_KEY]);
});

test('is idempotent', () => {
  const f = tmpFile();
  registerServer(f, '/ext/a');
  assert.equal(registerServer(f, '/ext/a'), 'unchanged');
});

test('updates path after upgrade but keeps user-customised alwaysAllow', () => {
  const f = tmpFile();
  registerServer(f, '/ext/a');
  const c = read(f);
  c.mcpServers[SERVER_KEY].alwaysAllow = ['editor_active'];
  fs.writeFileSync(f, JSON.stringify(c));
  assert.equal(registerServer(f, '/ext/b'), 'updated');
  const e = getRegistered(f);
  assert.deepEqual(e.args, ['/ext/b/dist/bridge.js']);
  assert.deepEqual(e.alwaysAllow, ['editor_active']);
});

test('refuses to overwrite invalid JSON', () => {
  const f = tmpFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{ not json');
  assert.throws(() => registerServer(f, '/ext/a'), /not valid JSON/);
  assert.equal(fs.readFileSync(f, 'utf8'), '{ not json');
});
