#!/usr/bin/env node
/**
 * Zero-dependency .epro2 / .epro archive verifier & JLCEDA Pro round-trip
 * import snippet generator.
 *
 * Checks:
 *   1. Valid ZIP central directory + CRC-32 for every entry (handles bit-3 data descriptors).
 *   2. Metadata (project2.json / project.json) & DOCHEAD/sheet/PCB counts.
 *   3. Missing schematic page warning (e.g. PCB-only .epro2 exports).
 *   4. project2.json title vs filename stem mismatch warning (JLCEDA Pro getProjectFile quirk).
 *   5. Whether the archive sits inside JLCEDA Pro's APP_PROJECT_DIR whitelist
 *      (outside paths trigger a misleading "导入的zip格式不符合标准!" error in V4.1).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function readZipEntries(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Not a valid ZIP archive (missing PK local file header magic)');
  }
  // Locate End of Central Directory record (EOCD)
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd === -1) throw new Error('ZIP End-of-Central-Directory record not found');

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Corrupt ZIP central directory at offset ${pos}`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Corrupt local header for entry ${name}`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compSlice = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(compSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`Size mismatch for ${name}: expected ${uncompSize}, got ${data.length}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`CRC-32 mismatch for ${name}: expected ${expectedCrc.toString(16)}, got ${actualCrc.toString(16)}`);
    }
    entries.set(name, { name, method, compSize, uncompSize, crc32: actualCrc, data });
  }
  return entries;
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDir(filePath, dirPath) {
  const f = normalizeForCompare(filePath);
  const d = normalizeForCompare(dirPath).replace(/[\\/]+$/, '');
  return f.startsWith(`${d}${path.sep}`) || f === d;
}

function loadAppProjectDirs(configPath) {
  const candidate = configPath || path.join(os.homedir(), 'Documents', 'LCEDA-Pro', 'config.json');
  if (!fs.existsSync(candidate)) return { configPath: candidate, found: false, dirs: [] };
  try {
    const cfg = JSON.parse(fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, ''));
    const dirs = Array.isArray(cfg.APP_PROJECT_DIR) ? cfg.APP_PROJECT_DIR : [];
    return { configPath: candidate, found: true, dirs };
  } catch (err) {
    return { configPath: candidate, found: true, dirs: [], error: err.message };
  }
}

export function verifyArchive(archivePath, { configPath, requireSchematic = true, requirePcb = false } = {}) {
  const abs = path.resolve(archivePath);
  const ext = path.extname(abs).toLowerCase();
  const stem = path.basename(abs, ext);
  const blockers = [];
  const warnings = [];
  const info = [];

  if (!fs.existsSync(abs)) {
    throw new Error(`Archive not found: ${abs}`);
  }
  const buf = fs.readFileSync(abs);
  if (buf.length === 0) {
    throw new Error(`Archive is empty (0 bytes): ${abs}`);
  }

  const entries = readZipEntries(buf);
  const names = [...entries.keys()];
  let format = 'unknown';
  let title = null;
  let editorVersion = null;
  let schematicCount = 0;
  let schematicPageCount = 0;
  let pcbCount = 0;
  let docTypeCounts = {};
  let pcbPrimitives = null;
  let tombstonesSkipped = 0;

  if (entries.has('project2.json')) {
    format = 'epro2';
    const meta = JSON.parse(entries.get('project2.json').data.toString('utf8'));
    title = meta.title ?? null;
    editorVersion = meta.editorVersion ?? null;

    const epruNames = names.filter((n) => n.toLowerCase().endsWith('.epru'));
    if (epruNames.length === 0) {
      blockers.push('Missing .epru payload inside .epro2 archive');
    } else {
      const epruText = entries.get(epruNames[0]).data.toString('utf8');
      let curDocType = null;
      const prims = { COMPONENT: 0, LINE: 0, VIA: 0, POUR: 0, POURED: 0, REGION: 0 };
      for (const rawLine of epruText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || !line.includes('||') || line === '|||') continue;
        const sep = line.indexOf('||');
        const head = JSON.parse(line.slice(0, sep));
        const bodyRaw = line.slice(sep + 2).replace(/\|+$/, '');
        if (!bodyRaw) {
          tombstonesSkipped += 1;
          continue;
        }
        const body = JSON.parse(bodyRaw);
        if (head.type === 'DOCHEAD') {
          curDocType = body.docType || 'UNKNOWN';
          docTypeCounts[curDocType] = (docTypeCounts[curDocType] || 0) + 1;
        } else if (curDocType === 'PCB' && Object.prototype.hasOwnProperty.call(prims, head.type)) {
          prims[head.type] += 1;
        }
      }
      schematicCount = docTypeCounts.SCH || 0;
      schematicPageCount = docTypeCounts.SCH_PAGE || 0;
      pcbCount = docTypeCounts.PCB || 0;
      if (pcbCount > 0) pcbPrimitives = prims;
    }

    if (title && title !== stem) {
      warnings.push(
        `Archive filename "${stem}" differs from project2.json title "${title}" (JLCEDA Pro getProjectFile keeps the original project title; importing will default to "${title}").`,
      );
    }
  } else if (entries.has('project.json')) {
    format = 'epro';
    const meta = JSON.parse(entries.get('project.json').data.toString('utf8'));
    title = meta.config?.title ?? null;
    editorVersion = meta.config?.editorVersion ?? null;
    const sheets = names.filter((n) => n.startsWith('SHEET/') && n.endsWith('.esch'));
    const pcbs = names.filter((n) => n.startsWith('PCB/') && n.endsWith('.epcb'));
    schematicCount = Object.keys(meta.schematics || {}).length;
    schematicPageCount = sheets.length;
    pcbCount = pcbs.length;
    docTypeCounts = {
      SCH: schematicCount,
      SCH_PAGE: schematicPageCount,
      PCB: pcbCount,
      SYMBOL: names.filter((n) => n.startsWith('SYMBOL/') && n.endsWith('.esym')).length,
      FOOTPRINT: names.filter((n) => n.startsWith('FOOTPRINT/') && n.endsWith('.efoo')).length,
    };
  } else {
    blockers.push('Archive contains neither project2.json (.epro2) nor project.json (.epro)');
  }

  if (requireSchematic && schematicPageCount === 0) {
    warnings.push('No schematic page found inside archive (PCB-only export). Pass --no-require-schematic to silence.');
  }
  if (requirePcb && pcbCount === 0) {
    blockers.push('No PCB document found inside archive (--require-pcb set).');
  }
  if (pcbPrimitives && pcbPrimitives.POUR > pcbPrimitives.POURED) {
    warnings.push(`PCB has ${pcbPrimitives.POUR} POUR region(s) but only ${pcbPrimitives.POURED} POURED fill(s) — run doc reload + pour-rebuild before export.`);
  }

  const appDirs = loadAppProjectDirs(configPath);
  if (appDirs.found && !appDirs.error && appDirs.dirs.length > 0) {
    const inside = appDirs.dirs.some((d) => isInsideDir(abs, d));
    if (!inside) {
      warnings.push(
        `Archive path is outside JLCEDA Pro APP_PROJECT_DIR (${appDirs.dirs.join(', ')}). In V4.1, double-clicking or calling readFileFromFileSystem outside APP_PROJECT_DIR fails with a misleading "导入的zip格式不符合标准!" error. Copy inside an allowed directory or add the parent folder to APP_PROJECT_DIR.`,
      );
    } else {
      info.push('Archive resides inside JLCEDA Pro APP_PROJECT_DIR.');
    }
  }

  return {
    ok: blockers.length === 0,
    path: abs,
    sizeBytes: buf.length,
    format,
    title,
    editorVersion,
    entryCount: names.length,
    schematicCount,
    schematicPageCount,
    pcbCount,
    docTypeCounts,
    pcbPrimitives,
    tombstonesSkipped,
    blockers,
    warnings,
    info,
  };
}

export function buildRoundtripInvokeScript(archivePath, importFolderPath) {
  const src = JSON.stringify(path.resolve(archivePath));
  const dst = JSON.stringify(path.resolve(importFolderPath));
  return `// Auto-generated by scripts/epro2-verify.mjs
// Run via: lceda-pro invoke --session <headless-session-id> --code-file <this-file>
// Both source archive and destination folder must sit inside JLCEDA Pro APP_PROJECT_DIR.
const archivePath = ${src};
const importFolder = ${dst};
const file = await eda.sys_FileSystem.readFileFromFileSystem(archivePath);
if (!file) {
  throw new Error(\`readFileFromFileSystem returned empty for \${archivePath} (check APP_PROJECT_DIR in Documents/LCEDA-Pro/config.json)\`);
}
const info = await eda.sys_FileManager.extractProjectInfo(file);
await eda.sys_FileSystem.createDirectoryInFileSystem(importFolder).catch(() => {});
const imported = await eda.sys_FileManager.importProjectByProjectFile(file, 'JLCEDA Pro', undefined, {
  operation: 'Offline Client Local Path',
  folderPath: importFolder,
  fileFormat: 'eprj3',
});
if (!imported || !imported.uuid) {
  throw new Error('importProjectByProjectFile failed to return a project UUID');
}
const opened = await eda.dmt_Project.openProject(imported.uuid);
await eda.dmt_Project.waitForReady().catch(() => {});
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const pageCount = (schematics || []).reduce((acc, s) => acc + ((s.page || []).length), 0);
return {
  roundtripOk: Boolean(opened),
  archiveSize: file.size,
  extractedTitle: info?.title ?? null,
  editorVersion: info?.editorVersion ?? null,
  importedName: imported.friendlyName,
  schematicCount: (schematics || []).length,
  schematicPageCount: pageCount,
  pcbCount: (pcbs || []).length,
};
`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['json', 'strict', 'require-pcb', 'no-require-schematic', 'help'].includes(key)) {
        flags[key] = true;
      } else {
        flags[key] = argv[i + 1];
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/epro2-verify.mjs <archive.epro2|archive.epro> [options]

Options:
  --config <path>          Path to LCEDA-Pro config.json
  --require-pcb            Fail if archive has 0 PCB documents
  --no-require-schematic   Do not warn on PCB-only archives
  --emit-invoke <file|->   Emit JLCEDA Pro round-trip import JS snippet
  --import-dir <dir>       Temp folder used by emitted snippet (must be inside APP_PROJECT_DIR)
  --strict                 Exit 1 on warnings as well as blockers
  --out <file>             Write output as UTF-8 file (avoids PowerShell 5.1 UTF-16LE redirect)
  --json                   Output JSON`);
      process.exit(0);
    }
    const res = verifyArchive(positional[0], {
      configPath: flags.config,
      requirePcb: Boolean(flags['require-pcb']),
      requireSchematic: !flags['no-require-schematic'],
    });
    if (flags['emit-invoke']) {
      const importDir = flags['import-dir'] || path.join(path.dirname(res.path), '_roundtrip_verify');
      const script = buildRoundtripInvokeScript(res.path, importDir);
      if (flags['emit-invoke'] === '-') {
        process.stdout.write(script);
      } else {
        fs.writeFileSync(path.resolve(flags['emit-invoke']), script, 'utf8');
        res.emittedInvoke = path.resolve(flags['emit-invoke']);
      }
    }
    if (flags['emit-invoke'] !== '-') {
      const rendered = flags.json
        ? `${JSON.stringify(res, null, 2)}\n`
        : [
            `[epro2-verify] ${res.format.toUpperCase()} "${res.title}" (${res.sizeBytes} bytes, ${res.entryCount} entries)`,
            `  SCH=${res.schematicCount}  SCH_PAGE=${res.schematicPageCount}  PCB=${res.pcbCount}  editorVersion=${res.editorVersion || 'unknown'}`,
            ...(res.pcbPrimitives ? [`  PCB primitives: ${JSON.stringify(res.pcbPrimitives)}`] : []),
            ...res.blockers.map((b) => `  [BLOCKER] ${b}`),
            ...res.warnings.map((w) => `  [WARN]    ${w}`),
            ...res.info.map((m) => `  [OK]      ${m}`),
          ].join('\n') + '\n';
      if (flags.out) {
        fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
        fs.writeFileSync(path.resolve(flags.out), rendered, 'utf8');
        console.log(`Wrote epro2-verify report -> ${path.resolve(flags.out)} (ok=${res.ok})`);
      } else {
        process.stdout.write(rendered);
      }
    }
    if (!res.ok || (flags.strict && res.warnings.length > 0)) {
      process.exit(1);
    }
  } catch (err) {
    console.error(`[epro2-verify] ${err.message}`);
    process.exit(1);
  }
}
