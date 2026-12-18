/**
 * Profile & write-safety policy for lceda-pro-mcp-bridge.mjs.
 *
 * Profiles (LCEDA_PROFILE):
 *   - readonly : Only inspection/discovery/validation commands and read-only invoke snippets.
 *                Blocks open, stop, session.close/abort, mode switches, and mutating eda.* calls.
 *   - edit     : Normal schematic/PCB authoring & export; blocks stop, session.abort, mode switches,
 *                and deleteProject. When confirmWriteEnabled=true, mutating calls require
 *                `arguments.confirmWrite === true` (stripped before forwarding upstream).
 *   - full     : Default backwards-compatible mode. When confirmWriteEnabled=true, destructive
 *                calls (stop, session.abort, deleteProject, mode switch) require confirmWrite.
 */

import fs from 'node:fs';

export const VALID_PROFILES = new Set(['readonly', 'edit', 'full']);

const READONLY_PATHS = new Set([
  'doctor',
  'session',
  'session.list',
  'doc',
  'doc.api',
  'doc.external',
  'doc.format',
  'format',
  'format.validate',
  'functions',
  'activate',
  'mode.query',
]);

const DESTRUCTIVE_PATHS = new Set([
  'stop',
  'session.abort',
  'mode.set',
  'mode.switch',
]);

// Strip JS line/block comments and string literals' contents? Keep strings intact when
// checking dynamic access, strip comments so comments don't cause false positives.
function stripComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1 ');
}

const MUTATING_CODE_PATTERNS = [
  { re: /\.\s*create[A-Za-z0-9_]*\s*\(/, reason: 'create*' },
  { re: /\.\s*modify[A-Za-z0-9_]*\s*\(/, reason: 'modify*' },
  { re: /\.\s*delete[A-Za-z0-9_]*\s*\(/, reason: 'delete*' },
  { re: /\.\s*remove[A-Za-z0-9_]*\s*\(/, reason: 'remove*' },
  { re: /\.\s*setState_[A-Za-z0-9_]*\s*\(/, reason: 'setState_*' },
  { re: /\.\s*set[A-Z][A-Za-z0-9_]*\s*\(/, reason: 'set*' },
  { re: /\.\s*save[A-Za-z0-9_]*\s*\(/, reason: 'save*' },
  { re: /\.\s*import[A-Za-z0-9_]*\s*\(/, reason: 'import*' },
  { re: /\.\s*update[A-Za-z0-9_]*\s*\(/, reason: 'update*' },
  { re: /\.\s*replace[A-Za-z0-9_]*\s*\(/, reason: 'replace*' },
  { re: /\.\s*place[A-Za-z0-9_]*\s*\(/, reason: 'place*' },
  { re: /\.\s*move[A-Za-z0-9_]*\s*\(/, reason: 'move*' },
  { re: /\.\s*copy[A-Za-z0-9_]*\s*\(/, reason: 'copy*' },
  { re: /\.\s*rename[A-Za-z0-9_]*\s*\(/, reason: 'rename*' },
  { re: /\.\s*add[A-Z]?[A-Za-z0-9_]*\s*\(/, reason: 'add*' },
  { re: /\.\s*clear[A-Za-z0-9_]*\s*\(/, reason: 'clear*' },
  { re: /\.\s*rebuild[A-Za-z0-9_]*\s*\(/, reason: 'rebuild*' },
  { re: /\.\s*startAutoRouting\s*\(/, reason: 'startAutoRouting' },
  { re: /\.\s*done\s*\(/, reason: 'primitive.done()' },
  { re: /\.\s*openProject\s*\(/, reason: 'openProject (discards unsaved edits)' },
  { re: /\.\s*closeDocument\s*\(/, reason: 'closeDocument' },
  { re: /\beda\s*\[/, reason: 'dynamic eda[...] property access' },
  { re: /\bReflect\s*\.\s*(?:get|set|apply)\s*\(/, reason: 'Reflect access' },
  { re: /\b(?:eval|Function)\s*\(/, reason: 'dynamic eval/Function' },
  { re: /\b(?:require|import)\s*\(/, reason: 'dynamic module import' },
  { re: /\bprocess\s*\.\s*(?:exit|kill)\s*\(/, reason: 'process exit/kill' },
];

const DESTRUCTIVE_CODE_PATTERNS = [
  { re: /\.\s*deleteProject\s*\(/, reason: 'deleteProject' },
  { re: /\.\s*deleteFileInFileSystem\s*\(/, reason: 'deleteFileInFileSystem' },
];

export function normalizeProfile(raw) {
  const v = String(raw || 'full').trim().toLowerCase();
  if (!VALID_PROFILES.has(v)) {
    throw new Error(`Invalid LCEDA_PROFILE "${raw}" (expected readonly, edit, or full)`);
  }
  return v;
}

function readInvokeSource(input) {
  if (!input || typeof input !== 'object') return { source: '', unreadable: false };
  if (typeof input.code === 'string' && input.code.length > 0) {
    return { source: input.code, unreadable: false };
  }
  if (typeof input.codeFile === 'string' && input.codeFile.length > 0) {
    if (input.codeFile === '-') return { source: '', unreadable: true, reason: 'stdin codeFile cannot be inspected' };
    try {
      return { source: fs.readFileSync(input.codeFile, 'utf8'), unreadable: false };
    } catch (err) {
      return { source: '', unreadable: true, reason: `cannot read codeFile (${err.message})` };
    }
  }
  return { source: '', unreadable: false };
}

function findPatternHits(source, patterns) {
  const cleaned = stripComments(source);
  const hits = [];
  for (const p of patterns) {
    if (p.re.test(cleaned)) hits.push(p.reason);
  }
  return hits;
}

function stripConfirmWrite(args) {
  if (!args || typeof args !== 'object') return args;
  let next = args;
  if (Object.prototype.hasOwnProperty.call(next, 'confirmWrite')) {
    const { confirmWrite: _drop, ...rest } = next;
    next = rest;
  }
  if (next.input && typeof next.input === 'object' && Object.prototype.hasOwnProperty.call(next.input, 'confirmWrite')) {
    const { confirmWrite: _drop2, ...restInput } = next.input;
    next = { ...next, input: restInput };
  }
  return next;
}

export function evaluateToolCall(toolName, rawArgs, { profile = 'full', confirmWriteEnabled = false } = {}) {
  const normalizedName = String(toolName || '');
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const confirmWrite = args.confirmWrite === true || args.input?.confirmWrite === true;
  const sanitizedArgs = stripConfirmWrite(args);

  // help and discover are always read-only
  if (normalizedName !== 'lceda-pro.call' && normalizedName !== 'lceda_pro_call') {
    return { allowed: true, sanitizedArgs };
  }

  const cmdPath = String(sanitizedArgs.path || '').trim();
  const input = sanitizedArgs.input && typeof sanitizedArgs.input === 'object' ? sanitizedArgs.input : {};

  if (profile === 'readonly') {
    if (READONLY_PATHS.has(cmdPath)) {
      return { allowed: true, sanitizedArgs };
    }
    if (cmdPath === 'mode' && (input.action === 'query' || input.query === true)) {
      return { allowed: true, sanitizedArgs };
    }
    if (cmdPath === 'invoke') {
      if ((input.extUuid && input.extUuid !== 'eda') || (input.fn && input.fn !== 'run')) {
        return {
          allowed: false,
          reason: `Blocked by LCEDA_PROFILE=readonly: uninspectable extension call (${input.extUuid || 'eda'}.${input.fn || 'run'})`,
        };
      }
      const { source, unreadable, reason } = readInvokeSource(input);
      if (unreadable) {
        return { allowed: false, reason: `Blocked by LCEDA_PROFILE=readonly: ${reason}` };
      }
      const hits = findPatternHits(source, MUTATING_CODE_PATTERNS);
      if (hits.length > 0) {
        return {
          allowed: false,
          reason: `Blocked by LCEDA_PROFILE=readonly: invoke contains mutating/unsafe pattern(s): ${hits.join(', ')}`,
        };
      }
      return { allowed: true, sanitizedArgs };
    }
    return {
      allowed: false,
      reason: `Blocked by LCEDA_PROFILE=readonly: command "${cmdPath || '<empty>'}" is not permitted in readonly mode`,
    };
  }

  if (profile === 'edit') {
    if (DESTRUCTIVE_PATHS.has(cmdPath) || (cmdPath === 'mode' && input.action !== 'query')) {
      return {
        allowed: false,
        reason: `Blocked by LCEDA_PROFILE=edit: destructive/global command "${cmdPath}" requires LCEDA_PROFILE=full`,
      };
    }
    if (cmdPath === 'invoke') {
      if ((input.extUuid && input.extUuid !== 'eda') || (input.fn && input.fn !== 'run')) {
        return {
          allowed: false,
          reason: `Blocked by LCEDA_PROFILE=readonly: uninspectable extension call (${input.extUuid || 'eda'}.${input.fn || 'run'})`,
        };
      }
      const { source, unreadable, reason } = readInvokeSource(input);
      if (unreadable) {
        return { allowed: false, reason: `Blocked by LCEDA_PROFILE=edit: ${reason}` };
      }
      const destructiveHits = findPatternHits(source, DESTRUCTIVE_CODE_PATTERNS);
      if (destructiveHits.includes('deleteProject')) {
        return {
          allowed: false,
          reason: 'Blocked by LCEDA_PROFILE=edit: deleteProject requires LCEDA_PROFILE=full',
        };
      }
      if (confirmWriteEnabled && !confirmWrite) {
        const mutHits = findPatternHits(source, MUTATING_CODE_PATTERNS);
        if (mutHits.length > 0) {
          return {
            allowed: false,
            reason: `Write confirmation required (LCEDA_CONFIRM_WRITE=1): pass confirmWrite: true for mutating invoke (${mutHits.slice(0, 4).join(', ')})`,
          };
        }
      }
      return { allowed: true, sanitizedArgs };
    }
    if (confirmWriteEnabled && !confirmWrite && !READONLY_PATHS.has(cmdPath)) {
      return {
        allowed: false,
        reason: `Write confirmation required (LCEDA_CONFIRM_WRITE=1): pass confirmWrite: true for "${cmdPath}"`,
      };
    }
    return { allowed: true, sanitizedArgs };
  }

  // profile === 'full'
  if (confirmWriteEnabled && !confirmWrite) {
    if (DESTRUCTIVE_PATHS.has(cmdPath)) {
      return {
        allowed: false,
        reason: `Confirmation required (LCEDA_CONFIRM_WRITE=1): pass confirmWrite: true for destructive command "${cmdPath}"`,
      };
    }
    if (cmdPath === 'invoke') {
      const { source } = readInvokeSource(input);
      const destructiveHits = findPatternHits(source, DESTRUCTIVE_CODE_PATTERNS);
      if (destructiveHits.length > 0) {
        return {
          allowed: false,
          reason: `Confirmation required (LCEDA_CONFIRM_WRITE=1): pass confirmWrite: true for ${destructiveHits.join(', ')}`,
        };
      }
    }
  }
  return { allowed: true, sanitizedArgs };
}
