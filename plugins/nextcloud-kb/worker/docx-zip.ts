import { inflateRawSync } from 'node:zlib'

export const MAX_DOCX_ARCHIVE_BYTES = 20 * 1024 * 1024
export const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const LOCAL_FILE_SIGNATURE = 0x04034b50

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557)
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset
      }
    }
  }
  return -1
}

/** Extract one entry from a ZIP archive by name (case-insensitive fallback). */
export function extractZipEntry(bytes: Uint8Array, targetName: string): Uint8Array | null {
  if (bytes.byteLength < 22) {
    throw new Error('无效的 ZIP 归档（文件过短）')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocdOffset(bytes, view)
  if (eocdOffset === -1) {
    throw new Error('无效的 ZIP 归档（未找到目录尾记录）')
  }

  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  const wantLower = targetName.toLowerCase()

  let cursor = cdOffset
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error('ZIP 中央目录损坏')
    }
    const compressionMethod = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameStart = cursor + 46
    const name = decodeUtf8(bytes.subarray(nameStart, nameStart + nameLen))
    cursor = nameStart + nameLen + extraLen + commentLen

    if (name !== targetName && name.toLowerCase() !== wantLower) {
      continue
    }
    if (uncompressedSize > MAX_DOCX_XML_BYTES) {
      throw new Error(`文档 XML 解压体积过大（${uncompressedSize} 字节）`)
    }
    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_SIGNATURE
    ) {
      throw new Error('ZIP 本地文件头损坏')
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new Error('ZIP 数据区越界')
    }
    const compressed = bytes.subarray(dataStart, dataEnd)
    if (compressionMethod === 0) {
      return compressed
    }
    if (compressionMethod === 8) {
      return inflateRawSync(compressed, { maxOutputLength: MAX_DOCX_XML_BYTES })
    }
    throw new Error(`不支持的 ZIP 压缩方式：${compressionMethod}`)
  }
  return null
}
