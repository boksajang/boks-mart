// IPC 조회 훅 — data:changed 이벤트의 scope가 맞으면 자동으로 다시 조회한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DataScope, IpcChannel, IpcReq, IpcRes } from '@shared/ipc'
import { api, onEvent } from '@/lib/api'

export interface IpcQuery<T> {
  data: T | undefined
  loading: boolean
  error: string | null
  reload: () => Promise<void>
}

export function useIpc<C extends IpcChannel>(
  channel: C,
  req: IpcReq<C>,
  opts: { scopes?: DataScope[]; enabled?: boolean; deps?: unknown[] } = {}
): IpcQuery<IpcRes<C>> {
  const [data, setData] = useState<IpcRes<C>>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const reqKey = JSON.stringify(req ?? null)
  const seq = useRef(0)
  const enabled = opts.enabled ?? true

  const reload = useCallback(async () => {
    if (!enabled) return
    const my = ++seq.current
    setLoading(true)
    try {
      const res = await (api as (c: string, r?: unknown) => Promise<IpcRes<C>>)(channel, req)
      if (my === seq.current) {
        setData(res)
        setError(null)
      }
    } catch (e) {
      if (my === seq.current) setError((e as Error).message)
    } finally {
      if (my === seq.current) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, reqKey, enabled, ...(opts.deps ?? [])])

  useEffect(() => {
    void reload()
  }, [reload])

  const scopesKey = (opts.scopes ?? []).join(',')
  useEffect(() => {
    if (!scopesKey) return
    const scopes = scopesKey.split(',')
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = onEvent('data:changed', ({ scopes: changed }) => {
      if (changed.some((s) => scopes.includes(s))) {
        // 여러 변경이 몰려오면 한 번만 조회
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => void reload(), 120)
      }
    })
    return () => {
      off()
      if (timer) clearTimeout(timer)
    }
  }, [scopesKey, reload])

  return { data, loading, error, reload }
}

/** 이벤트 구독 훅 */
export function useEvent<E extends Parameters<typeof onEvent>[0]>(name: E, cb: Parameters<typeof onEvent<E>>[1]): void {
  const ref = useRef(cb)
  ref.current = cb
  useEffect(() => onEvent(name, (p) => ref.current(p)), [name])
}
