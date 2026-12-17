import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const MCP_URL = process.env.MICU_KNOWLEDGE_URL || 'https://agent.micuapi.ai/_micu/knowledge/mcp';
const TOKEN_FILE =
  process.env.MICU_KNOWLEDGE_TOKEN_FILE ||
  path.join(os.homedir(), '.easyeda-agent', 'micu-knowledge.token');
const CACHE_DIR =
  process.env.MICU_CACHE_DIR || path.join(os.homedir(), '.easyeda-agent', 'micu-cache');
const CACHE_BYPASS = process.env.MICU_CACHE_BYPASS === '1';
const DEFAULT_TIMEOUT_MS = Number(process.env.MICU_KNOWLEDGE_TIMEOUT_MS || 260000);
const MAX_CONCURRENCY = Math.max(1, Number(process.env.MICU_MAX_CONCURRENCY || 6));
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

const CACHE_TTL_MS = {
  datasheet_read: 30 * 24 * 60 * 60 * 1000,
  parameter_lookup: 30 * 24 * 60 * 60 * 1000,
  datasheet_search: 7 * 24 * 60 * 60 * 1000,
  selection_context: 24 * 60 * 60 * 1000,
  part_detail: 24 * 60 * 60 * 1000,
  parts_search: 6 * 60 * 60 * 1000,
};
const MAX_CACHE_TTL_MS = Math.max(...Object.values(CACHE_TTL_MS));
const PRUNE_THRESHOLD_FILES = 200;

const QUOTA_ERROR_RE =
  /免费调用.*已用完|今日.*(?:次数|额度|上限)|(?:daily|api|free)\s*quota|quota\s*(?:exceeded|exhausted|limit|reached)|rate[_\s-]?limit(?:ed|\s*exceeded|\s*reached)?|too many requests|CONTENT_WITHHELD|暂时无法核对/i;
const SESSION_EXPIRED_RE = /session|mcp-session-id|not initialized|unknown session|expired/i;
const PENDING_ACQUISITION_RE =
  /^(?:pending|queued|running|processing|downloading|parsing|indexing|in[_\s-]?progress|failed|error)$/i;

let cachedToken = '';
let cachedTokenMtimeMs = -1;
let warnedMissingToken = false;

let sessionId = null;
let sessionInitialized = false;
let protocolVersion = DEFAULT_PROTOCOL_VERSION;
let initPromise = null;

let activeUpstream = 0;
const upstreamWaiters = [];
const inFlight = new Set();

function loadToken(force = false) {
  const fromEnv = (process.env.MICU_KNOWLEDGE_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const stat = fs.statSync(TOKEN_FILE);
    if (!force && stat.mtimeMs === cachedTokenMtimeMs && cachedToken) {
      return cachedToken;
    }
    cachedToken = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    cachedTokenMtimeMs = stat.mtimeMs;
    if (cachedToken) warnedMissingToken = false;
    return cachedToken;
  } catch {
    cachedToken = '';
    cachedTokenMtimeMs = -1;
    if (!warnedMissingToken) {
      warnedMissingToken = true;
      process.stderr.write(
        `[micu-knowledge-bridge] Missing token. Set MICU_KNOWLEDGE_TOKEN or create ${TOKEN_FILE}\n`,
      );
    }
    return '';
  }
}

function writeMessage(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch (err) {
    process.stderr.write(`[micu-knowledge-bridge] stdout write failed: ${err.message}\n`);
  }
}

function writeError(id, code, message, data) {
  if (id === undefined || id === null) return;
  writeMessage({
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  });
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function getCachePath(toolName, args) {
  const safeTool = String(toolName).replace(/[^a-zA-Z0-9_-]/g, '_');
  const key = crypto
    .createHash('sha256')
    .update(`${toolName}:${stableStringify(args || {})}`)
    .digest('hex');
  return path.join(CACHE_DIR, `${safeTool}-${key}.json`);
}

function readCachedToolResult(toolName, args) {
  if (CACHE_BYPASS) return null;
  const ttl = CACHE_TTL_MS[toolName];
  if (!ttl) return null;
  const filePath = getCachePath(toolName, args);
  try {
    const entry = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!entry || typeof entry.savedAt !== 'number' || !entry.result) return null;
    if (Date.now() - entry.savedAt > ttl) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore concurrent removal
      }
      return null;
    }
    return entry.result;
  } catch {
    return null;
  }
}

function extractResultText(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
}

function extractPayload(result, texts) {
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  if (!texts) return null;
  try {
    const parsed = JSON.parse(texts);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function extractErrorTexts(result, payload, texts) {
  const parts = [];
  if (result?.isError && texts) {
    parts.push(texts);
  }
  if (payload) {
    if (payload.ok === false || payload.isError === true) {
      if (typeof payload.message === 'string') parts.push(payload.message);
      if (typeof payload.code === 'string') parts.push(payload.code);
      if (typeof payload.status === 'string') parts.push(payload.status);
    }
    if (typeof payload.error === 'string') {
      parts.push(payload.error);
    } else if (payload.error && typeof payload.error === 'object') {
      if (typeof payload.error.code === 'string') parts.push(payload.error.code);
      if (typeof payload.error.message === 'string') parts.push(payload.error.message);
    }
    if (Array.isArray(payload.errors)) {
      for (const e of payload.errors) {
        if (typeof e === 'string') parts.push(e);
        else if (e && typeof e === 'object') {
          if (typeof e.code === 'string') parts.push(e.code);
          if (typeof e.message === 'string') parts.push(e.message);
        }
      }
    }
  } else if (texts && texts.length <= 512) {
    // Only inspect short plain-text non-JSON replies (never full datasheet pages)
    parts.push(texts);
  }
  return parts.join('\n');
}

function hasQuotaError(result, payload, texts) {
  if (payload && payload.ok === true && !result?.isError && !(payload.errors?.length > 0)) {
    return false;
  }
  const errText = extractErrorTexts(result, payload, texts);
  return Boolean(errText && QUOTA_ERROR_RE.test(errText));
}

function isUnsettledAcquisition(payload) {
  const acq = payload?.acquisition;
  if (!acq || typeof acq !== 'object') return false;
  if (acq.settled === false || acq.pending || acq.inProgress || acq.in_progress) return true;
  if (typeof acq.status === 'string' && PENDING_ACQUISITION_RE.test(acq.status.trim())) {
    return true;
  }
  return false;
}

function shouldCacheToolResult(toolName, result) {
  if (CACHE_BYPASS || !CACHE_TTL_MS[toolName] || !result || result.isError) return false;
  const texts = extractResultText(result);
  const payload = extractPayload(result, texts);
  if (!texts && !payload) return false;
  if (payload) {
    if (payload.ok === false || payload.isError === true) return false;
    if (Array.isArray(payload.errors) && payload.errors.length > 0) return false;
    if (payload.error) return false;
  }
  if (hasQuotaError(result, payload, texts)) return false;
  if (toolName === 'selection_context') {
    if (payload) {
      if (isUnsettledAcquisition(payload)) return false;
    } else if (/"settled"\s*:\s*false/i.test(texts)) {
      return false;
    }
  }
  return true;
}

function writeCachedToolResult(toolName, args, result) {
  if (!shouldCacheToolResult(toolName, result)) return;
  let tmpPath = '';
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const filePath = getCachePath(toolName, args);
    tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ savedAt: Date.now(), toolName, result }),
      'utf8',
    );
    fs.renameSync(tmpPath, filePath);
    tmpPath = '';
  } catch (err) {
    process.stderr.write(`[micu-knowledge-bridge] Cache write skipped: ${err.message}\n`);
    if (tmpPath) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

function pruneExpiredCacheOnce() {
  if (CACHE_BYPASS) return;
  try {
    const names = fs.readdirSync(CACHE_DIR);
    if (names.length < PRUNE_THRESHOLD_FILES) return;
    const now = Date.now();
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(CACHE_DIR, name);
      try {
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > MAX_CACHE_TTL_MS) {
          fs.unlinkSync(full);
        }
      } catch {
        // Ignore individual file error
      }
    }
  } catch {
    // Cache directory may not exist yet
  }
}

function appendFallbackHintIfQuotaHit(respObj) {
  const result = respObj?.result;
  if (!result || !Array.isArray(result.content)) return respObj;
  const texts = extractResultText(result);
  const payload = extractPayload(result, texts);
  if (hasQuotaError(result, payload, texts)) {
    result.content.push({
      type: 'text',
      text:
        '[micu-knowledge-bridge] Daily quota/rate limit reached (resets UTC 00:00 / Beijing 08:00). ' +
        'Stop retrying micu-knowledge for now and fall back to free local tools: ' +
        'standard-parts.json, `easyeda blocks search`, `easyeda lib search`, ' +
        '`easyeda lib datasheet --lcsc C...`, or `lceda-pro` lib_Device.search.',
    });
  }
  return respObj;
}

function parseSseBlock(block) {
  if (!block.trim()) return null;
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const payload = dataLines.join('\n').trim();
  if (!payload || payload === '[DONE]') return null;
  try {
    return JSON.parse(payload);
  } catch (err) {
    process.stderr.write(`[micu-knowledge-bridge] Failed to parse SSE JSON: ${err.message}\n`);
    return null;
  }
}

function parseSseMessages(rawText) {
  const messages = [];
  for (const block of rawText.split(/\r?\n\r?\n/)) {
    const parsed = parseSseBlock(block);
    if (parsed !== null) messages.push(parsed);
  }
  return messages;
}

async function withUpstreamSlot(fn) {
  if (activeUpstream >= MAX_CONCURRENCY) {
    await new Promise((resolve) => upstreamWaiters.push(resolve));
  }
  activeUpstream += 1;
  try {
    return await fn();
  } finally {
    activeUpstream -= 1;
    const next = upstreamWaiters.shift();
    if (next) next();
  }
}

function computeTimeoutMs(msg) {
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (msg?.method === 'tools/call' && msg?.params?.name === 'datasheet_jobs') {
    const waitSec = Number(msg?.params?.arguments?.waitSeconds || 0);
    if (Number.isFinite(waitSec) && waitSec > 0) {
      timeoutMs = Math.max(timeoutMs, (waitSec + 30) * 1000);
    }
  }
  return timeoutMs;
}

async function postUpstream(msg, token, onSseEvent) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (msg.method !== 'initialize') {
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), computeTimeoutMs(msg));

  try {
    const res = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(msg),
      signal: controller.signal,
    });
    const newSid = res.headers.get('mcp-session-id');
    if (newSid) sessionId = newSid;

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && contentType.includes('text/event-stream') && res.body && onSseEvent) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let eventCount = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const part of parts) {
          const evt = parseSseBlock(part);
          if (evt !== null) {
            eventCount += 1;
            onSseEvent(evt);
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const evt = parseSseBlock(buffer);
        if (evt !== null) {
          eventCount += 1;
          onSseEvent(evt);
        }
      }
      return { ok: true, status: res.status, statusText: res.statusText, contentType, streamed: true, eventCount, rawBody: '' };
    }

    const rawBody = await res.text();
    return { ok: res.ok, status: res.status, statusText: res.statusText, contentType, streamed: false, eventCount: 0, rawBody };
  } finally {
    clearTimeout(timer);
  }
}

async function ensureUpstreamSession(token, force = false) {
  if (sessionInitialized && !force) return;
  if (force) {
    sessionId = null;
    sessionInitialized = false;
  }
  if (initPromise) {
    await initPromise;
    return;
  }
  initPromise = (async () => {
    const initMsg = {
      jsonrpc: '2.0',
      id: '__bridge_init__',
      method: 'initialize',
      params: {
        protocolVersion: protocolVersion || DEFAULT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'micu-knowledge-bridge', version: '1.2.0' },
      },
    };
    const initRes = await postUpstream(initMsg, token);
    if (!initRes.ok) {
      throw new Error(`Auto-initialize failed (HTTP ${initRes.status}): ${initRes.rawBody.slice(0, 200)}`);
    }
    try {
      const evts = initRes.contentType.includes('text/event-stream')
        ? parseSseMessages(initRes.rawBody)
        : [JSON.parse(initRes.rawBody)];
      const negotiated = evts.find((e) => e?.result?.protocolVersion)?.result?.protocolVersion;
      if (negotiated) protocolVersion = negotiated;
    } catch {
      // Keep default protocolVersion
    }
    await postUpstream({ jsonrpc: '2.0', method: 'notifications/initialized' }, token);
    sessionInitialized = true;
  })();
  try {
    await initPromise;
  } finally {
    initPromise = null;
  }
}

function isSessionExpiredResponse(res, hadSession) {
  if (!hadSession) return false;
  if (res.status === 404) return true;
  if (res.status === 400 && SESSION_EXPIRED_RE.test(res.rawBody || '')) return true;
  return false;
}

async function forwardMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = msg.id !== undefined && msg.id !== null;
  const isToolCall = msg.method === 'tools/call' && msg.params?.name;

  try {
    // Handle ping locally so health checks never block on upstream or missing tokens
    if (msg.method === 'ping') {
      if (hasId) writeMessage({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }

    if (isToolCall) {
      const cached = readCachedToolResult(msg.params.name, msg.params.arguments);
      if (cached) {
        process.stderr.write(`[micu-knowledge-bridge] Cache hit: ${msg.params.name}\n`);
        writeMessage({ jsonrpc: '2.0', id: msg.id, result: cached });
        return;
      }
    }

    let token = loadToken(false);
    if (!token) {
      writeError(msg.id, -32001, `Missing micu-knowledge token (${TOKEN_FILE})`);
      return;
    }

    const emitEvent = (evt) => {
      if (msg.method === 'initialize' && evt?.result?.protocolVersion) {
        protocolVersion = evt.result.protocolVersion;
      }
      if (isToolCall && evt?.result) {
        writeCachedToolResult(msg.params.name, msg.params.arguments, evt.result);
        appendFallbackHintIfQuotaHit(evt);
      }
      writeMessage(evt);
    };

    const runOnce = async (activeToken, retriedSession, retriedAuth) => {
      if (msg.method === 'notifications/initialized') {
        if (initPromise) await initPromise;
      } else if (msg.method !== 'initialize' && !sessionInitialized) {
        await ensureUpstreamSession(activeToken, false);
      }
      const hadSession = (Boolean(sessionId) || sessionInitialized) && msg.method !== 'initialize';
      const res = await postUpstream(msg, activeToken, hasId ? emitEvent : undefined);

      if (!res.ok) {
        if (res.status === 401 && !retriedAuth) {
          const refreshed = loadToken(true);
          if (refreshed && refreshed !== activeToken) {
            process.stderr.write('[micu-knowledge-bridge] Reloaded token after HTTP 401; retrying\n');
            sessionId = null;
            sessionInitialized = false;
            return runOnce(refreshed, true, true);
          }
        }
        if (isSessionExpiredResponse(res, hadSession) && !retriedSession) {
          process.stderr.write(
            `[micu-knowledge-bridge] Upstream session expired (HTTP ${res.status}); re-initializing\n`,
          );
          await ensureUpstreamSession(activeToken, true);
          return runOnce(activeToken, true, retriedAuth);
        }
        if (res.status === 429) {
          writeError(
            msg.id,
            -32029,
            `micu-knowledge rate/daily quota limit (HTTP 429). Resets UTC 00:00 (Beijing 08:00). Fall back to local standard-parts.json, easyeda blocks/lib, or lceda-pro lib_Device.search. Upstream: ${res.rawBody.slice(0, 300)}`,
          );
          return false;
        }
        writeError(
          msg.id,
          -32002,
          `Upstream HTTP ${res.status}: ${res.rawBody.slice(0, 500) || res.statusText}`,
        );
        return false;
      }

      if (msg.method === 'initialize') {
        sessionInitialized = true;
      }

      if (!hasId || res.status === 202) {
        return;
      }

      if (res.streamed) {
        if (res.eventCount === 0) {
          writeError(msg.id, -32003, 'Empty SSE stream from micu-knowledge MCP');
        }
        return;
      }

      if (!res.rawBody.trim()) {
        return;
      }

      let events = [];
      if (res.contentType.includes('text/event-stream')) {
        events = parseSseMessages(res.rawBody);
        if (events.length === 0) {
          writeError(msg.id, -32003, 'Empty SSE stream from micu-knowledge MCP');
          return;
        }
      } else {
        const parsed = JSON.parse(res.rawBody);
        events = Array.isArray(parsed) ? parsed : [parsed];
      }

      for (const evt of events) {
        emitEvent(evt);
      }
    };

    // Serialize client `initialize` via initPromise so pipelined requests wait instead of double-initializing
    if (msg.method === 'initialize') {
      sessionId = null;
      sessionInitialized = false;
      const p = runOnce(token, false, false);
      initPromise = p.catch(() => {});
      try {
        await p;
      } finally {
        if (initPromise) initPromise = null;
      }
    } else if (msg.method === 'notifications/initialized') {
      await runOnce(token, false, false);
    } else {
      await withUpstreamSlot(() => runOnce(token, false, false));
    }
  } catch (err) {
    writeError(msg.id, -32000, `Bridge request error: ${err.message}`);
  }
}

pruneExpiredCacheOnce();

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

function dispatch(parsed) {
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of messages) {
    const p = forwardMessage(item).finally(() => inFlight.delete(p));
    inFlight.add(p);
  }
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[micu-knowledge-bridge] Invalid JSON input: ${err.message}\n`);
    return;
  }
  dispatch(parsed);
});

rl.on('close', () => {
  Promise.allSettled(Array.from(inFlight)).finally(() => process.exit(0));
});
