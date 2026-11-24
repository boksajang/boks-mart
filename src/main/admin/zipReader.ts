// zip 일부만 읽기 — 중앙 디렉터리로 원하는 항목만 꺼낸다 (백업 목록에서 정보 파일만 읽을 때 전체를 풀지 않기 위함)
import fs from 'node:fs'
import { inflateSync } from 'fflate'

export interface ZipEntryMeta {
  name: string
  method: number
  compressedSize: number
  size: number
  localOffset: number
}

const SIG_EOCD = 0x06054b50
const SIG_CEN = 0x02014b50
const SIG_LOC = 0x04034b50

function readFully(fd: number, buf: Buffer, position: number): void {
  let off = 0
  while (off < buf.length) {
    const n = fs.readSync(fd, buf, off, buf.length - off, position + off)
    if (n <= 0) throw new Error('zip 파일이 예상보다 짧습니다.')
    off += n
  }
}

function listEntriesFd(fd: number): ZipEntryMeta[] {
  const size = fs.fstatSync(fd).size
  if (size < 22) throw new Error('zip 파일이 아닙니다.')
  const tailLen = Math.min(size, 22 + 0xffff)
  const tail = Buffer.alloc(tailLen)
  readFully(fd, tail, size - tailLen)
  let eocd = -1
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('zip 파일이 아니거나 손상되었습니다.')
  const count = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdOffset = tail.readUInt32LE(eocd + 16)
  if (cdOffset + cdSize > size) throw new Error('zip 목록이 손상되었습니다.')
  const cd = Buffer.alloc(cdSize)
  readFully(fd, cd, cdOffset)
  const out: ZipEntryMeta[] = []
  let p = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CEN) throw new Error('zip 목록이 손상되었습니다.')
    const nameLen = cd.readUInt16LE(p + 28)
    const extraLen = cd.readUInt16LE(p + 30)
    const commentLen = cd.readUInt16LE(p + 32)
    out.push({
      name: cd.toString('utf8', p + 46, p + 46 + nameLen),
      method: cd.readUInt16LE(p + 10),
      compressedSize: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      localOffset: cd.readUInt32LE(p + 42)
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

function readEntryFd(fd: number, meta: ZipEntryMeta): Uint8Array {
  const lh = Buffer.alloc(30)
  readFully(fd, lh, meta.localOffset)
  if (lh.readUInt32LE(0) !== SIG_LOC) throw new Error(`zip 항목이 손상되었습니다: ${meta.name}`)
  const start = meta.localOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28)
  const data = Buffer.alloc(meta.compressedSize)
  readFully(fd, data, start)
  if (meta.method === 0) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (meta.method === 8) return inflateSync(data, { out: new Uint8Array(meta.size) })
  throw new Error(`지원하지 않는 압축 방식입니다: ${meta.method}`)
}

export function listZipEntries(file: string): ZipEntryMeta[] {
  const fd = fs.openSync(file, 'r')
  try {
    return listEntriesFd(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** 항목 목록 + 이름이 같은 항목들의 내용. 없는 항목은 data에 넣지 않는다. */
export function readZip(file: string, names: string[]): { entries: ZipEntryMeta[]; data: Record<string, Uint8Array> } {
  const fd = fs.openSync(file, 'r')
  try {
    const entries = listEntriesFd(fd)
    const data: Record<string, Uint8Array> = {}
    for (const name of names) {
      const meta = entries.find((e) => e.name === name)
      if (meta) data[name] = readEntryFd(fd, meta)
    }
    return { entries, data }
  } finally {
    fs.closeSync(fd)
  }
}
