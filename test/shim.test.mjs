// Smoke test: the MCP shim lists all tools, and tool calls reach a fake extension server
// over the real instance-discovery + bearer-token path. Run: node --test test/
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function rpc(child, id, method, params) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10000);
    const onData = (buf) => {
      for (const line of buf.toString().split('\n').filter(Boolean)) {
        const m = JSON.parse(line);
        if (m.id === id) {
          clearTimeout(t);
          child.stdout.off('data', onData);
          resolve(m);
        }
      }
    };
    child.stdout.on('data', onData);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('shim lists tools and forwards calls with bearer token', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bobbridge-'));
  const token = 'test-token';
  let seen;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, result: { echoed: seen.body } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = path.join(home, 'instances');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, port: srv.address().port, token, workspaceFolders: [root], appName: 'test', startedAt: Date.now() }),
  );

  const child = spawn(process.execPath, [path.join(root, 'dist', 'bridge.js')], {
    cwd: root,
    env: { ...process.env, IBM_BOB_BRIDGE_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  try {
    await rpc(child, 1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const list = await rpc(child, 2, 'tools/list', {});
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.includes('terminal_run'));
    assert.ok(names.includes('vscode_api'));
    assert.equal(new Set(names).size, names.length);

    const call = await rpc(child, 3, 'tools/call', { name: 'terminal_run', arguments: { command: 'echo hi' } });
    assert.ok(!call.result.isError, JSON.stringify(call));
    assert.equal(seen.url, '/call/terminal_run');
    assert.equal(seen.auth, `Bearer ${token}`);
    assert.equal(seen.body.command, 'echo hi');

    const bad = await rpc(child, 4, 'tools/call', { name: 'terminal_run', arguments: {} });
    assert.ok(bad.error || bad.result.isError, 'missing required arg must be rejected');
  } finally {
    child.kill();
    srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
