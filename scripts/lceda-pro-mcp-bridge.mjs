import { spawn } from 'node:child_process';
import readline from 'node:readline';

const LCEDA_PRO_BIN =
  (process.env.LCEDA_PRO_BIN || '').trim() ||
  (process.platform === 'win32' ? 'lceda-pro.exe' : 'lceda-pro');
const LCEDA_PRO_ARGS = ['--mcp', 'stdio'];

// Antigravity (and strict MCP tool-name validators) reject characters outside [a-zA-Z0-9_]
// in tool names (e.g. `lceda-pro.help`, `lceda-pro.discover`, `lceda-pro.call`).
// This thin stdio wrapper maps those to `lceda_pro_*` while still accepting either form.
const rawToSafe = new Map([
  ['lceda-pro.help', 'lceda_pro_help'],
  ['lceda-pro.discover', 'lceda_pro_discover'],
  ['lceda-pro.call', 'lceda_pro_call'],
]);
const safeToRaw = new Map([
  ['lceda_pro_help', 'lceda-pro.help'],
  ['lceda_pro_discover', 'lceda-pro.discover'],
  ['lceda_pro_call', 'lceda-pro.call'],
]);

const pendingToolsListIds = new Set();
const pendingIds = new Set();
let childExited = false;

function writeClient(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch (err) {
    process.stderr.write(`[lceda-pro-bridge] stdout write failed: ${err.message}\n`);
  }
}

function writeClientError(id, code, message) {
  if (id === undefined || id === null) return;
  writeClient({ jsonrpc: '2.0', id, error: { code, message } });
}

function sanitizeToolName(rawName) {
  if (rawToSafe.has(rawName)) return rawToSafe.get(rawName);
  let base = String(rawName).replace(/[^a-zA-Z0-9_]/g, '_');
  if (!/^[a-zA-Z_]/.test(base)) base = `t_${base}`;
  let candidate = base;
  let idx = 2;
  while (safeToRaw.has(candidate) && safeToRaw.get(candidate) !== rawName) {
    candidate = `${base}_${idx}`;
    idx += 1;
  }
  rawToSafe.set(rawName, candidate);
  safeToRaw.set(candidate, rawName);
  return candidate;
}

function rewriteServerMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  const hasId = msg.id !== undefined && msg.id !== null;
  if (hasId) pendingIds.delete(msg.id);

  if (hasId && pendingToolsListIds.has(msg.id)) {
    pendingToolsListIds.delete(msg.id);
    if (Array.isArray(msg.result?.tools)) {
      msg = {
        ...msg,
        result: {
          ...msg.result,
          tools: msg.result.tools.map((tool) => {
            if (!tool || typeof tool.name !== 'string') return tool;
            const safeName = sanitizeToolName(tool.name);
            const desc =
              typeof tool.description === 'string' && safeName !== tool.name
                ? `${tool.description} (alias for ${tool.name})`
                : tool.description;
            return { ...tool, name: safeName, description: desc };
          }),
        },
      };
    }
  }
  return msg;
}

function rewriteClientMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  const hasId = msg.id !== undefined && msg.id !== null;
  if (hasId) pendingIds.add(msg.id);
  if (hasId && msg.method === 'tools/list') {
    pendingToolsListIds.add(msg.id);
  }
  if (msg.method === 'tools/call' && typeof msg.params?.name === 'string') {
    const rawName = safeToRaw.get(msg.params.name);
    if (rawName) {
      return {
        ...msg,
        params: {
          ...msg.params,
          name: rawName,
        },
      };
    }
  }
  return msg;
}

const child = spawn(LCEDA_PRO_BIN, LCEDA_PRO_ARGS, {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

child.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
});

child.on('error', (err) => {
  childExited = true;
  process.stderr.write(`[lceda-pro-bridge] Failed to spawn ${LCEDA_PRO_BIN}: ${err.message}\n`);
  for (const id of pendingIds) {
    writeClientError(id, -32000, `Failed to start lceda-pro MCP: ${err.message}`);
  }
  pendingIds.clear();
  pendingToolsListIds.clear();
  process.exit(1);
});

child.on('exit', (code, signal) => {
  childExited = true;
  for (const id of pendingIds) {
    writeClientError(
      id,
      -32000,
      `lceda-pro MCP exited unexpectedly (code=${code}, signal=${signal})`,
    );
  }
  pendingIds.clear();
  pendingToolsListIds.clear();
  process.exit(code ?? 0);
});

const childRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
childRl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[lceda-pro-bridge] Invalid JSON from lceda-pro: ${err.message}\n`);
    return;
  }
  if (Array.isArray(parsed)) {
    writeClient(parsed.map(rewriteServerMessage));
  } else {
    writeClient(rewriteServerMessage(parsed));
  }
});

const stdinRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
stdinRl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[lceda-pro-bridge] Invalid JSON input: ${err.message}\n`);
    return;
  }
  if (childExited || !child.stdin.writable) {
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      writeClientError(item?.id, -32000, 'lceda-pro MCP process is not running');
    }
    return;
  }
  const rewritten = Array.isArray(parsed)
    ? parsed.map(rewriteClientMessage)
    : rewriteClientMessage(parsed);
  child.stdin.write(`${JSON.stringify(rewritten)}\n`);
});

stdinRl.on('close', () => {
  if (!childExited && child.stdin.writable) {
    child.stdin.end();
  }
  setTimeout(() => {
    if (!childExited) child.kill();
    process.exit(0);
  }, 3000).unref();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (!childExited) child.kill();
    process.exit(0);
  });
}
