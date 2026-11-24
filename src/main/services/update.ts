// 새 버전 확인 — 자동 업데이트는 하지 않는다. 확인만 하고 다운로드 페이지를 열어 준다.
// package.json의 boksMart.updateUrl:
//  - GitHub 저장소 주소(https://github.com/{owner}/{repo}) → GitHub Releases의 최신 릴리스를 조회
//  - 그 밖의 주소 → JSON 매니페스트 {version, url, notes?}
import { app, net } from 'electron'
import pkg from '../../../package.json'

export interface UpdateCheckResult {
  current: string
  latest: string | null
  url: string | null
  hasUpdate: boolean
  notes?: string
  /** 릴리스가 아직 없는 등 정보 없음 — 페이지만 열 수 있음 */
  pageUrl?: string | null
  error?: string
}

interface UpdateManifest {
  version: string
  url: string
  notes?: string
}

interface GithubRelease {
  tag_name?: string
  name?: string
  html_url?: string
  body?: string
  draft?: boolean
  prerelease?: boolean
}

const TIMEOUT_MS = 10000

export function cmpSemver(a: string, b: string): number {
  const pa = a.trim().replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.trim().replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  }
  return 0
}

/** https://github.com/owner/repo(.git)(/…) → { owner, repo } */
export function parseGithubRepo(url: string): { owner: string; repo: string } | null {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(url.trim())
  return m ? { owner: m[1], repo: m[2] } : null
}

async function fetchWithTimeout(url: string, headers: Record<string, string>): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    return await net.fetch(url, { cache: 'no-store', headers, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const current = app.getVersion()
  const updateUrl = (pkg as { boksMart?: { updateUrl?: string } }).boksMart?.updateUrl?.trim()
  if (!updateUrl) return { current, latest: null, url: null, hasUpdate: false, error: '업데이트 확인 주소가 설정되지 않았습니다.' }

  const gh = parseGithubRepo(updateUrl)
  try {
    if (gh) {
      const releasesPage = `https://github.com/${gh.owner}/${gh.repo}/releases`
      const res = await fetchWithTimeout(`https://api.github.com/repos/${gh.owner}/${gh.repo}/releases/latest`, {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'boks-mart-update-check'
      })
      if (res.status === 404) {
        return { current, latest: null, url: null, hasUpdate: false, pageUrl: releasesPage, error: '아직 배포된 새 버전이 없습니다.' }
      }
      if (res.status === 403 || res.status === 429) {
        return { current, latest: null, url: null, hasUpdate: false, pageUrl: releasesPage, error: '확인 요청이 많아 잠시 후 다시 시도해 주세요. 배포 페이지에서 직접 확인할 수도 있습니다.' }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const r = (await res.json()) as GithubRelease
      const latest = (r.tag_name || r.name || '').replace(/^v/i, '').trim()
      if (!latest) return { current, latest: null, url: null, hasUpdate: false, pageUrl: releasesPage, error: '최신 버전 정보를 읽지 못했습니다.' }
      return {
        current,
        latest,
        url: r.html_url || releasesPage,
        pageUrl: releasesPage,
        notes: r.body?.slice(0, 2000) || undefined,
        hasUpdate: cmpSemver(latest, current) > 0
      }
    }

    const res = await fetchWithTimeout(updateUrl, { 'User-Agent': 'boks-mart-update-check' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const m = (await res.json()) as UpdateManifest
    return { current, latest: m.version, url: m.url, notes: m.notes, hasUpdate: cmpSemver(m.version, current) > 0 }
  } catch (e) {
    const err = e as Error
    const msg = err.name === 'AbortError' ? '응답이 없습니다(시간 초과).' : err.message
    return {
      current,
      latest: null,
      url: null,
      hasUpdate: false,
      pageUrl: gh ? `https://github.com/${gh.owner}/${gh.repo}/releases` : null,
      error: `새 버전 정보를 가져오지 못했습니다: ${msg}`
    }
  }
}
