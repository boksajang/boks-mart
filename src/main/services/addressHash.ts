// 주소 해시 (공용) — 수집(naver)·배송지 변경(orders)·송장(invoice)이 반드시 같은 함수를 쓴다.
import crypto from 'node:crypto'
import { normalizeForCompare, normalizeTel } from '@shared/format'
import type { AddressFields } from '@shared/ipc/orders'

const sha1 = (s: string) => crypto.createHash('sha1').update(s, 'utf8').digest('hex')

/**
 * 주소 전체 해시 — override_base_hash(변경 당시 네이버 주소)와 동기화 충돌 판별에 쓴다.
 */
export function addressFieldsHash(f: Partial<AddressFields>): string {
  return sha1(
    [
      normalizeForCompare(f.receiverName),
      normalizeTel(f.tel1),
      normalizeTel(f.tel2),
      normalizeForCompare(f.zip),
      normalizeForCompare(f.addr1),
      normalizeForCompare(f.addr2),
      normalizeForCompare(f.deliveryMemo)
    ].join('|')
  )
}

/** 합포장 비교 키 원문 — 같은 수취인·연락처·주소. 개인정보가 비어 있으면 null */
export function bundleKeyOf(f: { receiverName?: string | null; tel1?: string | null; zip?: string | null; addr1?: string | null; addr2?: string | null }): string | null {
  const name = normalizeForCompare(f.receiverName)
  const addr = normalizeForCompare(`${f.addr1 ?? ''}${f.addr2 ?? ''}`)
  if (!name || !addr) return null
  return [name, normalizeTel(f.tel1), normalizeForCompare(f.zip), addr].join('|')
}

/** order_pii.address_hash 값 (유효 주소 기준) */
export function bundleAddressHash(f: Parameters<typeof bundleKeyOf>[0]): string | null {
  const k = bundleKeyOf(f)
  return k ? sha1(k) : null
}
