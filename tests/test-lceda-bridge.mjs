import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { evaluateToolCall, normalizeProfile } from '../scripts/lceda-pro-policy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = path.join(repoRoot, 'scripts', 'lceda-pro-mcp-bridge.mjs');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-bridge-test-'));

// Mock upstream lceda-pro stdio MCP server exposing raw dot/hyphen tool names
const mockScript = path.join(tmpRoot, 'mock-lceda.mjs');
fs.writeFileSync(
  mockScript,
  `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function handle(msg) {
  if (msg.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          { name: 'lceda-pro.help', description: 'Help' },
          { name: 'lceda-pro.discover', description: 'Discover' },
          { name: 'lceda-pro.call', description: 'Call command' },
        ],
      },
    };
  }
  if (msg.method === 'tools/call') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: { echoName: msg.params.name, echoArgs: msg.params.arguments },
    };
  }
  return { jsonrpc: '2.0', id: msg.id, result: { ok: true } };
}
rl.on('line', (line) => {
  if (!line.trim()) return;
  const parsed = JSON.parse(line);
  const out = Array.isArray(parsed) ? parsed.map(handle) : handle(parsed);
  process.stdout.write(JSON.stringify(out) + '\\n');
});
rl.on('close', () => process.exit(0));
`,
  'utf8',
);

const readOnlyCodeFile = path.join(tmpRoot, 'ro.js');
fs.writeFileSync(readOnlyCodeFile, '// create comment ignored\nreturn await eda.dmt_Project.getCurrentProjectInfo();\n', 'utf8');
const writeCodeFile = path.join(tmpRoot, 'rw.js');
fs.writeFileSync(writeCodeFile, 'await eda.sch_Document.save();\nreturn true;\n', 'utf8');

function spawnBridge(extraEnv = {}) {
  const child = spawn(process.execPath, [BRIDGE], {
    env: {
      ...process.env,
      LCEDA_PRO_BIN: process.execPath,
      LCEDA_PRO_ARGS: JSON.stringify([mockScript]),
      LCEDA_PROFILE: 'full',
      LCEDA_CONFIRM_WRITE: '0',
      ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const parsed = JSON.parse(line);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const msg of items) {
      if (msg.id !== undefined && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  const send = (msg) => {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
    return new Promise((resolve) => pending.set(msg.id, resolve));
  };
  const sendBatch = (msgs) => {
    child.stdin.write(`${JSON.stringify(msgs)}\n`);
    return Promise.all(msgs.map((m) => new Promise((resolve) => pending.set(m.id, resolve))));
  };
  const close = () => {
    child.stdin.end();
    return new Promise((resolve) => child.on('exit', resolve));
  };
  return { send, sendBatch, close };
}

try {
  // 1. Direct policy checks
  assert.equal(normalizeProfile('READONLY'), 'readonly');
  assert.throws(() => normalizeProfile('superuser'), /Invalid LCEDA_PROFILE/);
  assert.equal(evaluateToolCall('lceda_pro_call', { path: 'doctor' }, { profile: 'readonly' }).allowed, true);
  assert.equal(evaluateToolCall('lceda_pro_call', { path: 'open' }, { profile: 'readonly' }).allowed, false);
  assert.equal(
    evaluateToolCall('lceda_pro_call', { path: 'invoke', input: { code: 'return eda["sch_Document"]' } }, { profile: 'readonly' }).allowed,
    false,
  );
  assert.equal(
    evaluateToolCall('lceda_pro_call', { path: 'invoke', input: { extUuid: 'custom', fn: 'run' } }, { profile: 'readonly' }).allowed,
    false,
  );
  assert.equal(
    evaluateToolCall('lceda_pro_call', { path: 'invoke', input: { codeFile: readOnlyCodeFile } }, { profile: 'readonly' }).allowed,
    true,
  );
  assert.equal(
    evaluateToolCall('lceda_pro_call', { path: 'invoke', input: { codeFile: writeCodeFile } }, { profile: 'readonly' }).allowed,
    false,
  );
  assert.equal(
    evaluateToolCall('lceda_pro_call', { path: 'invoke', input: { code: 'await eda.dmt_Project.deleteProject("x")' } }, { profile: 'edit' }).allowed,
    false,
  );

  // 2. Stdio test: default full profile (tool-name sanitization + alias mapping)
  {
    const b = spawnBridge();
    const list = await b.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['lceda_pro_help', 'lceda_pro_discover', 'lceda_pro_call'],
    );
    const call = await b.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'lceda_pro_call', arguments: { path: 'doctor', input: {} } },
    });
    assert.equal(call.result.echoName, 'lceda-pro.call');
    await b.close();
  }

  // 3. Stdio test: readonly profile (blocks open & mutating invoke, allows batch mix)
  {
    const b = spawnBridge({ LCEDA_PROFILE: 'readonly' });
    const list = await b.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const callTool = list.result.tools.find((t) => t.name === 'lceda_pro_call');
    assert.ok(callTool.description.includes('profile=readonly'));

    const [rOk, rBlocked] = await b.sendBatch([
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lceda_pro_call', arguments: { path: 'session.list', input: {} } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lceda_pro_call', arguments: { path: 'invoke', input: { code: 'await eda.sch_Document.save();' } } } },
    ]);
    assert.ok(rOk.result);
    assert.equal(rBlocked.error.code, -32001);
    assert.match(rBlocked.error.message, /readonly/);
    await b.close();
  }

  // 4. Stdio test: edit profile + confirmWrite=1 (strips confirmWrite before forwarding)
  {
    const b = spawnBridge({ LCEDA_PROFILE: 'edit', LCEDA_CONFIRM_WRITE: '1' });
    const denied = await b.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'lceda_pro_call', arguments: { path: 'invoke', input: { code: 'await eda.sch_Document.save();' } } },
    });
    assert.equal(denied.error.code, -32001);
    assert.match(denied.error.message, /confirmWrite/);

    const allowed = await b.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'lceda_pro_call',
        arguments: { path: 'invoke', confirmWrite: true, input: { code: 'await eda.sch_Document.save();' } },
      },
    });
    assert.ok(allowed.result);
    assert.equal('confirmWrite' in allowed.result.echoArgs, false, 'confirmWrite must be stripped before forwarding');

    const stopDenied = await b.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'lceda_pro_call', arguments: { path: 'stop', confirmWrite: true } },
    });
    assert.equal(stopDenied.error.code, -32001);
    await b.close();
  }

  console.log('ALL_LCEDA_BRIDGE_TESTS_PASSED');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
