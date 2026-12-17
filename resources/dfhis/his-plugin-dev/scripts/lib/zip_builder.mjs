import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { sha256Hex } from './env_config.mjs';

// Precomputed IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function validateZipEntryPath(name) {
  if (typeof name !== 'string' || !name.length) {
    throw new Error('ZIP 条目名为空');
  }
  if (name.includes('\0')) {
    throw new Error(`ZIP 条目含非法 NUL 字节: ${name}`);
  }
  if (name.includes('\\')) {
    throw new Error(`ZIP 条目禁止反斜杠路径: ${name}`);
  }
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw new Error(`ZIP 条目禁止绝对路径: ${name}`);
  }
  const parts = name.split('/');
  if (parts.some((p) => p === '..')) {
    throw new Error(`ZIP 条目检测到路径穿越 (..): ${name}`);
  }
  return name;
}

/**
 * Create a standard ZIP buffer from entries: [{ name: string, content: string | Buffer }]
 * Zero external dependencies (pure Node.js zlib deflateRawSync).
 */
export function buildZipBuffer(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('ZIP 条目列表不能为空');
  }
  const localParts = [];
  const centralParts = [];
  const seen = new Set();
  let offset = 0;

  for (const entry of entries) {
    const name = validateZipEntryPath(entry.name);
    if (seen.has(name)) {
      throw new Error(`ZIP 条目重复: ${name}`);
    }
    seen.add(name);
    const isDir = name.endsWith('/');
    const rawBuf = isDir
      ? Buffer.alloc(0)
      : (Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content ?? ''), 'utf8'));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(rawBuf);
    const compressed = isDir ? Buffer.alloc(0) : zlib.deflateRawSync(rawBuf);
    const useDeflate = !isDir && compressed.length < rawBuf.length;
    const method = useDeflate ? 8 : 0;
    const dataBuf = useDeflate ? compressed : rawBuf;

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed 2.0
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0x5421, 12); // mod date
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localParts.push(lfh, nameBuf, dataBuf);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4); // Unix + 2.0
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x5421, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra
    cdh.writeUInt16LE(0, 32); // comment
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE((((isDir ? 0o040755 : 0o100644) << 16) >>> 0), 38); // external attrs
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Safely parse and verify a ZIP buffer with path-traversal, symlink, and CRC32 checks.
 */
export function parseZipBuffer(zipBuf) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('无效 ZIP 文件：长度不足');
  }
  // Find End of Central Directory (EOCD)
  let eocdOffset = -1;
  const minPos = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效 ZIP 文件：未找到 EOCD 标记');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('ZIP 中央目录越界');
  }

  const entries = [];
  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > cdOffset + cdSize || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`ZIP 中央目录第 ${idx} 项损坏`);
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuf.readUInt32LE(cursor + 16);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const extAttrs = zipBuf.readUInt32LE(cursor + 38);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);

    const unixMode = (extAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error('ZIP 含符号链接条目（安全拦截）');
    }

    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    validateZipEntryPath(name);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP 本地头损坏: ${name}`);
    }
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > zipBuf.length) {
      throw new Error(`ZIP 数据区越界: ${name}`);
    }
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    let content;
    if (method === 0) {
      content = Buffer.from(compSlice);
    } else if (method === 8) {
      content = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`不支持的 ZIP 压缩算法 ${method}: ${name}`);
    }
    if (content.length !== uncompSize) {
      throw new Error(`ZIP 解压字节数不匹配: ${name}`);
    }
    if (crc32(content) !== expectedCrc) {
      throw new Error(`ZIP CRC32 校验失败: ${name}`);
    }
    entries.push({
      name,
      isDirectory: name.endsWith('/'),
      size: content.length,
      sha256: sha256Hex(content),
      content,
      text: content.toString('utf8'),
    });
  }

  return entries;
}

/**
 * Write ZIP to disk with 0600 permissions and immediately perform round-trip readback verification.
 */
export function writeAndVerifyZip(filePath, entries) {
  const buf = buildZipBuffer(entries);
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
  fs.writeFileSync(abs, buf, { mode: 0o600 });
  try {
    fs.chmodSync(abs, 0o600);
  } catch {
    // ignore on non-POSIX
  }
  const parsed = parseZipBuffer(fs.readFileSync(abs));
  if (parsed.length !== entries.length) {
    throw new Error('ZIP 往返校验条目数不一致');
  }
  return {
    zipPath: abs,
    zipSha256: sha256Hex(buf),
    sizeBytes: buf.length,
    entries: parsed.map((e) => ({ name: e.name, size: e.size, sha256: e.sha256 })),
  };
}
