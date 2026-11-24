import { contextBridge, ipcRenderer, webUtils } from 'electron'

const api = {
  platform: process.platform,
  async invoke(channel: string, req?: unknown): Promise<unknown> {
    const res = await ipcRenderer.invoke(channel, req)
    if (res && typeof res === 'object' && (res as { __ipcError?: boolean }).__ipcError) {
      const e = new Error((res as { message: string }).message) as Error & { code?: string }
      e.code = (res as { code?: string }).code
      throw e
    }
    return res
  },
  on(name: string, cb: (payload: unknown) => void): () => void {
    const ch = `evt:${name}`
    const listener = (_e: unknown, payload: unknown) => cb(payload)
    ipcRenderer.on(ch, listener)
    return () => ipcRenderer.removeListener(ch, listener)
  },
  /** 끌어다 놓은 File 객체의 실제 경로 */
  pathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  }
}

contextBridge.exposeInMainWorld('boks', api)
