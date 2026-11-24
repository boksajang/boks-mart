// 우편번호 검색 (카카오 우편번호 서비스) — 필요할 때만 스크립트를 불러온다
const SCRIPT_URL = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js'
const LOAD_TIMEOUT_MS = 10000

export interface PostcodeResult {
  zonecode: string
  address: string
  roadAddress: string
  jibunAddress: string
  autoJibunAddress?: string
  userSelectedType: 'R' | 'J'
  bname: string
  buildingName: string
  apartment: 'Y' | 'N'
}

interface PostcodeInstance {
  embed: (el: HTMLElement, opts?: { q?: string; autoClose?: boolean }) => void
}

interface PostcodeCtor {
  new (opts: { oncomplete: (data: PostcodeResult) => void; width?: string | number; height?: string | number; animation?: boolean }): PostcodeInstance
}

declare global {
  interface Window {
    kakao?: { Postcode?: PostcodeCtor }
  }
}

let loading: Promise<PostcodeCtor> | null = null

function ctor(): PostcodeCtor | undefined {
  return window.kakao?.Postcode
}

export function loadPostcode(): Promise<PostcodeCtor> {
  const ready = ctor()
  if (ready) return Promise.resolve(ready)
  if (loading) return loading
  loading = new Promise<PostcodeCtor>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = SCRIPT_URL
    s.async = true
    const fail = (msg: string) => {
      clearTimeout(timer)
      s.remove()
      loading = null
      reject(new Error(msg))
    }
    const timer = setTimeout(() => fail('주소 검색 서비스 응답이 늦습니다.'), LOAD_TIMEOUT_MS)
    s.onload = () => {
      clearTimeout(timer)
      const c = ctor()
      if (c) resolve(c)
      else fail('주소 검색 서비스를 사용할 수 없습니다.')
    }
    s.onerror = () => fail('주소 검색 서비스를 불러오지 못했습니다.')
    document.head.appendChild(s)
  })
  return loading
}

/** 선택 결과 → 기본주소 (도로명이면 참고항목(동·건물명)을 괄호로 덧붙임) */
export function baseAddressOf(d: PostcodeResult): string {
  if (d.userSelectedType === 'J') return d.jibunAddress || d.autoJibunAddress || d.address
  const extra: string[] = []
  if (d.bname && /[동로가]$/.test(d.bname)) extra.push(d.bname)
  if (d.buildingName && d.apartment === 'Y') extra.push(d.buildingName)
  const road = d.roadAddress || d.address
  return extra.length ? `${road} (${extra.join(', ')})` : road
}
