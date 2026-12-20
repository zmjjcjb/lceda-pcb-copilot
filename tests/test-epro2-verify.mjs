import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildRoundtripInvokeScript, verifyArchive } from '../scripts/epro2-verify.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function makeZip(entries, { useDataDescriptor = false } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = (zlib.crc32 ? zlib.crc32(raw) : (() => {
      let c = 0xffffffff;
      for (const b of raw) {
        c ^= b;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      return (c ^ 0xffffffff) >>> 0;
    })()) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(useDataDescriptor ? 0x0008 : 0x0000, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(useDataDescriptor ? 0 : crc, 14);
    lfh.writeUInt32LE(useDataDescriptor ? 0 : comp.length, 18);
    lfh.writeUInt32LE(useDataDescriptor ? 0 : raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    localParts.push(lfh, nameBuf, comp);
    let ddLen = 0;
    if (useDataDescriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(comp.length, 8);
      dd.writeUInt32LE(raw.length, 12);
      localParts.push(dd);
      ddLen = 16;
    }

    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(useDataDescriptor ? 0x0008 : 0x0000, 8);
    cdfh.writeUInt16LE(8, 10);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(comp.length, 20);
    cdfh.writeUInt32LE(raw.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt32LE(offset, 42);
    cdParts.push(cdfh, nameBuf);

    offset += 30 + nameBuf.length + comp.length + ddLen;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epro2-verify-test-'));

try {
  const allowedDir = path.join(tmpRoot, 'allowed');
  const outsideDir = path.join(tmpRoot, 'outside');
  fs.mkdirSync(allowedDir);
  fs.mkdirSync(outsideDir);
  const cfgPath = path.join(tmpRoot, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ APP_PROJECT_DIR: [allowedDir] }), 'utf8');

  const epru = [
    '{"type":"DOCHEAD"}||{"docType":"SCH","uuid":"s1"}|',
    '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p1"}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b1"}|',
    '{"type":"COMPONENT","id":"c0"}||{}|',
    '{"type":"POUR","id":"po1"}||{}|',
    '{"type":"POURED","id":"pd1"}||{}|',
    '{"type":"LINE","id":"deleted-line"}|||',
  ].join('\n');

  // 1. Clean .epro2 with bit-3 data descriptor inside APP_PROJECT_DIR
  const okPath = path.join(allowedDir, 'MyBoard.epro2');
  fs.writeFileSync(
    okPath,
    makeZip({ 'project2.json': JSON.stringify({ title: 'MyBoard', editorVersion: '4.1.128' }), 'MyBoard.epru': epru }, { useDataDescriptor: true }),
  );
  const rOk = verifyArchive(okPath, { configPath: cfgPath, requirePcb: true });
  assert.equal(rOk.ok, true);
  assert.equal(rOk.warnings.length, 0);
  assert.equal(rOk.schematicPageCount, 1);
  assert.equal(rOk.pcbPrimitives.COMPONENT, 1);
  assert.equal(rOk.tombstonesSkipped, 1);

  // 2. Title mismatch + PCB-only + outside APP_PROJECT_DIR
  const pcbOnlyEpru = '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b1"}|\n{"type":"POUR","id":"po1"}||{}|';
  const warnPath = path.join(outsideDir, 'Renamed.epro2');
  fs.writeFileSync(
    warnPath,
    makeZip({ 'project2.json': JSON.stringify({ title: 'OriginalName', editorVersion: '4.1.128' }), 'OriginalName.epru': pcbOnlyEpru }),
  );
  const rWarn = verifyArchive(warnPath, { configPath: cfgPath });
  assert.ok(rWarn.warnings.some((w) => w.includes('OriginalName')));
  assert.ok(rWarn.warnings.some((w) => w.includes('No schematic page')));
  assert.ok(rWarn.warnings.some((w) => w.includes('APP_PROJECT_DIR')));
  assert.ok(rWarn.warnings.some((w) => w.includes('POURED')));

  // 3. Corrupted CRC in central directory throws
  const badBuf = Buffer.from(fs.readFileSync(okPath));
  const cdPos = badBuf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cdPos > 0);
  badBuf[cdPos + 16] ^= 0xff; // flip CRC-32 LSB of first central directory entry
  const badPath = path.join(allowedDir, 'corrupt.epro2');
  fs.writeFileSync(badPath, badBuf);
  assert.throws(() => verifyArchive(badPath, { configPath: cfgPath }), /CRC-32 mismatch/);

  // 4. Emitted round-trip script parses cleanly as async JS body
  const js = buildRoundtripInvokeScript(okPath, path.join(allowedDir, '_rt'));
  new AsyncFunction('eda', js);
  assert.ok(js.includes('importProjectByProjectFile'));

  console.log('ALL_EPRO2_VERIFY_TESTS_PASSED');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
