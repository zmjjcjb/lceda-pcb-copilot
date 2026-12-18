import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = path.join(repoRoot, 'scripts', 'micu-knowledge-mcp-bridge.mjs');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'micu-bridge-test-'));
const tokenFile = path.join(tmpRoot, 'token.txt');
const cacheDir = path.join(tmpRoot, 'cache');

let expectedToken = 'tok-v1';
let activeSession = 'sid-1';
let initCount = 0;
let count401 = 0;
let rotateOn401Token = null;
let callCounts = {};
let forceExpireNext = false;
let lastProtocolHeader = null;
let server;

function startMockServer() {
  return new Promise((resolve) => {
    server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${expectedToken}`) {
        count401 += 1;
        if (rotateOn401Token) {
          fs.writeFileSync(tokenFile, rotateOn401Token, 'utf8');
          rotateOn401Token = null;
        }
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (body.method === 'initialize') {
        initCount += 1;
        activeSession = `sid-${initCount}`;
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': activeSession,
        });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } },
        }));
        return;
      }
      lastProtocolHeader = req.headers['mcp-protocol-version'] || null;
      if (req.headers['mcp-session-id'] !== activeSession || (forceExpireNext && body.method === 'tools/call')) {
        forceExpireNext = false;
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'session expired' }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'parts_search' }] } }));
        return;
      }
      if (body.method === 'tools/call') {
        const name = body.params.name;
        const args = body.params.arguments || {};
        const key = `${name}:${args.case || ''}`;
        callCounts[key] = (callCounts[key] || 0) + 1;

        if (args.case === 'slew_rate_limit') {
          const payload = { ok: true, text: 'Output slew rate limit is 10 V/us. No quota exceeded here.' };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload },
          }));
          return;
        }
        if (args.case === 'quota_fail') {
          const payload = { ok: false, errors: ['今日免费调用次数已用完'] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload },
          }));
          return;
        }
        if (args.case === 'transient_fail') {
          const payload = { ok: false, errors: ['upstream timeout'] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
          }));
          return;
        }
        if (args.case === 'unsettled') {
          const payload = { ok: true, acquisition: { status: 'running' }, errors: [] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
          }));
          return;
        }
        if (args.case === 'partial_ok') {
          const payload = { status: 'partial', ok: true, errors: [], records: [{ productCode: 'C123' }] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload },
          }));
          return;
        }
        if (args.case === 'slow_sse') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { step: 1 } })}\n\n`);
          setTimeout(() => {
            res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '{"ok":true}' }] } })}\n\n`);
            res.end();
          }, 300);
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, n: callCounts[key] }) }] },
        }));
        return;
      }
      res.writeHead(400);
      res.end('unknown');
    });
    server.listen(0, '127.0.0.1', () => {
      resolve(server.address().port);
    });
  });
}

function spawnBridge(url) {
  const child = spawn(process.execPath, [BRIDGE], {
    env: {
      ...process.env,
      MICU_KNOWLEDGE_URL: url,
      MICU_KNOWLEDGE_TOKEN_FILE: tokenFile,
      MICU_CACHE_DIR: cacheDir,
      MICU_KNOWLEDGE_TOKEN: '',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const events = [];
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    events.push({ ts: Date.now(), msg });
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  const send = (msg) => {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
    if (msg.id === undefined) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      pending.set(msg.id, { resolve, reject });
    });
  };
  return { child, send, events };
}

try {
  const port = await startMockServer();
  const url = `http://127.0.0.1:${port}/mcp`;
  const { child, send, events } = spawnBridge(url);

  // (a) Local ping works without token
  const ping1 = await send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.deepEqual(ping1.result, {});
  assert.equal(initCount, 0);

  // Create token and test (b) pipelined initialize + initialized + tools/list
  fs.writeFileSync(tokenFile, 'tok-v1\n', 'utf8');
  const pInit = send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const pList = send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
  const [rInit, rList] = await Promise.all([pInit, pList]);
  assert.equal(rInit.result.serverInfo.name, 'mock');
  assert.equal(rList.result.tools.length, 1);
  assert.equal(initCount, 1, 'pipelined init should not double-initialize');
  assert.equal(lastProtocolHeader, '2025-03-26');

  // (c) "slew rate limit" must NOT trigger quota hint and MUST cache
  const rSlew1 = await send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'datasheet_read', arguments: { case: 'slew_rate_limit' } } });
  assert.equal(rSlew1.result.content.length, 1, 'no false-positive quota hint appended');
  const rSlew2 = await send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'datasheet_read', arguments: { case: 'slew_rate_limit' } } });
  assert.equal(rSlew2.result.content.length, 1);
  assert.equal(callCounts['datasheet_read:slew_rate_limit'], 1, 'valid datasheet cached');

  // (d) real quota failure must append hint and NOT cache
  const rQuota1 = await send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'quota_fail' } } });
  assert.equal(rQuota1.result.content.length, 2, 'fallback hint appended on quota error');
  await send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'quota_fail' } } });
  assert.equal(callCounts['parts_search:quota_fail'], 2, 'quota failure not cached');

  // (e) ok:false transient error must NOT cache and must NOT append quota hint
  const rTrans = await send({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'transient_fail' } } });
  assert.equal(rTrans.result.content.length, 1);
  await send({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'transient_fail' } } });
  assert.equal(callCounts['parts_search:transient_fail'], 2, 'transient ok:false not cached');

  // (f) unsettled selection_context acquisition must NOT cache
  await send({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'selection_context', arguments: { case: 'unsettled' } } });
  await send({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'selection_context', arguments: { case: 'unsettled' } } });
  assert.equal(callCounts['selection_context:unsettled'], 2, 'unsettled acquisition not cached');

  // (g) partial + ok:true parts_search MUST cache
  await send({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'partial_ok' } } });
  await send({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'parts_search', arguments: { case: 'partial_ok' } } });
  assert.equal(callCounts['parts_search:partial_ok'], 1, 'partial ok:true cached');

  // (h) 404 session expiry auto-recovers
  forceExpireNext = true;
  const rExp = await send({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'datasheet_jobs', arguments: { case: 'after_exp' } } });
  assert.ok(rExp.result);
  assert.equal(initCount, 2, 're-initialized on 404 session expiry');

  // (i1) proactive token hot-reload (mtime changed before request)
  expectedToken = 'tok-v2';
  fs.writeFileSync(tokenFile, 'tok-v2', 'utf8');
  const rAuth1 = await send({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'datasheet_jobs', arguments: { case: 'after_mtime' } } });
  assert.ok(rAuth1.result, 'proactive mtime token reload succeeded');

  // (i2) reactive 401 retry (write new token only inside the 401 response handler)
  expectedToken = 'tok-v3';
  rotateOn401Token = 'tok-v3';
  const rAuth2 = await send({ jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'datasheet_jobs', arguments: { case: 'after_401' } } });
  assert.ok(rAuth2.result, 'reactive 401 token force-reload succeeded');
  assert.equal(count401, 1, 'saw one 401 before retrying');
  assert.equal(initCount, 3, 're-initialized after reactive 401 token reload');

  // (j) & (k) Concurrency + streaming SSE
  const t0 = Date.now();
  const pSlow = send({ jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'datasheet_jobs', arguments: { case: 'slow_sse' } } });
  const rFastPing = await send({ jsonrpc: '2.0', id: 17, method: 'ping' });
  const pingMs = Date.now() - t0;
  const rFastCache = await send({ jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'datasheet_read', arguments: { case: 'slew_rate_limit' } } });
  assert.deepEqual(rFastPing.result, {});
  assert.ok(rFastCache.result);
  assert.ok(pingMs < 200, `ping was blocked by slow call (${pingMs}ms)`);
  const rSlow = await pSlow;
  assert.ok(rSlow.result);
  const progEvt = events.find((e) => e.msg.method === 'notifications/progress');
  const slowDoneEvt = events.find((e) => e.msg.id === 16);
  assert.ok(progEvt && slowDoneEvt, 'SSE progress notification and final response emitted');
  assert.ok(slowDoneEvt.ts - progEvt.ts >= 150, `SSE not streamed incrementally (delta=${slowDoneEvt.ts - progEvt.ts}ms)`);

  // Verify no leftover .tmp files in cacheDir
  const leftoverTmp = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.tmp'));
  assert.equal(leftoverTmp.length, 0, 'no leftover tmp files');

  child.stdin.end();
  await new Promise((resolve) => child.on('exit', resolve));
  console.log('ALL_MICU_BRIDGE_TESTS_PASSED', { initCount, pingMs, sseDeltaMs: slowDoneEvt.ts - progEvt.ts });
} finally {
  server?.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
