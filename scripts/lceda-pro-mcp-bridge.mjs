import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { evaluateToolCall, normalizeProfile } from './lceda-pro-policy.mjs';

const LCEDA_PRO_BIN =
  (process.env.LCEDA_PRO_BIN || '').trim() ||
  (process.platform === 'win32' ? 'lceda-pro.exe' : 'lceda-pro');
const LCEDA_PRO_ARGS = process.env.LCEDA_PRO_ARGS
  ? JSON.parse(process.env.LCEDA_PRO_ARGS)
  : ['--mcp', 'stdio'];
const LCEDA_PROFILE = normalizeProfile(process.env.LCEDA_PROFILE || 'full');
const LCEDA_CONFIRM_WRITE = ['1', 'true', 'yes'].includes(
  String(process.env.LCEDA_CONFIRM_WRITE || '').trim().toLowerCase(),
);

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
            let desc =
              typeof tool.description === 'string' && safeName !== tool.name
                ? `${tool.description} (alias for ${tool.name})`
                : tool.description;
            if (
              safeName === 'lceda_pro_call' &&
              typeof desc === 'string' &&
              (LCEDA_PROFILE !== 'full' || LCEDA_CONFIRM_WRITE)
            ) {
              const tags = [`profile=${LCEDA_PROFILE}`];
              if (LCEDA_CONFIRM_WRITE) tags.push('confirmWrite=required');
              desc = `${desc} [${tags.join(', ')}]`;
            }
            return { ...tool, name: safeName, description: desc };
          }),
        },
      };
    }
  }
  return msg;
}

function processClientMessage(msg) {
  if (!msg || typeof msg !== 'object') return { forward: msg };
  if (msg.method === 'tools/call' && typeof msg.params?.name === 'string') {
    const decision = evaluateToolCall(msg.params.name, msg.params.arguments, {
      profile: LCEDA_PROFILE,
      confirmWriteEnabled: LCEDA_CONFIRM_WRITE,
    });
    if (!decision.allowed) {
      return {
        blocked: {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          error: { code: -32001, message: decision.reason },
        },
      };
    }
    const rawName = safeToRaw.get(msg.params.name) || msg.params.name;
    msg = {
      ...msg,
      params: {
        ...msg.params,
        name: rawName,
        arguments: decision.sanitizedArgs,
      },
    };
  }
  const hasId = msg.id !== undefined && msg.id !== null;
  if (hasId) pendingIds.add(msg.id);
  if (hasId && msg.method === 'tools/list') {
    pendingToolsListIds.add(msg.id);
  }
  return { forward: msg };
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
  if (Array.isArray(parsed)) {
    const toForward = [];
    for (const item of parsed) {
      const res = processClientMessage(item);
      if (res.blocked) {
        if (item?.id !== undefined && item?.id !== null) writeClient(res.blocked);
      } else {
        toForward.push(res.forward);
      }
    }
    if (toForward.length > 0) {
      child.stdin.write(`${JSON.stringify(toForward)}\n`);
    }
  } else {
    const res = processClientMessage(parsed);
    if (res.blocked) {
      if (parsed?.id !== undefined && parsed?.id !== null) writeClient(res.blocked);
    } else {
      child.stdin.write(`${JSON.stringify(res.forward)}\n`);
    }
  }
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
