// Slash commands are written to Bob's commands folder without overwriting user-authored files. Run: node --test test/
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-cmd-')), 'slashCommands.cjs');
await esbuild.build({ entryPoints: [path.join(root, 'src/slashCommands.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const { installSlashCommands, MANAGED_MARKER } = createRequire(import.meta.url)(out);

const tmpDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-cmds-')), 'commands');

test('creates /bridge and /ibm-bob-bridge with a description', () => {
  const d = tmpDir();
  assert.deepEqual(installSlashCommands(d).sort(), ['bridge', 'ibm-bob-bridge']);
  for (const n of ['bridge', 'ibm-bob-bridge']) {
    const text = fs.readFileSync(path.join(d, `${n}.md`), 'utf8');
    assert.match(text, /^---\ndescription: .+\n---\n/);
    assert.ok(text.includes(MANAGED_MARKER));
  }
});

test('is idempotent', () => {
  const d = tmpDir();
  installSlashCommands(d);
  assert.deepEqual(installSlashCommands(d), []);
});

test('refreshes a managed file that is out of date', () => {
  const d = tmpDir();
  installSlashCommands(d);
  fs.writeFileSync(path.join(d, 'bridge.md'), `old\n${MANAGED_MARKER}\n`);
  assert.deepEqual(installSlashCommands(d), ['bridge']);
});

test('never overwrites a user-authored command of the same name', () => {
  const d = tmpDir();
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'bridge.md'), 'my own command\n');
  assert.deepEqual(installSlashCommands(d), ['ibm-bob-bridge']);
  assert.equal(fs.readFileSync(path.join(d, 'bridge.md'), 'utf8'), 'my own command\n');
});
