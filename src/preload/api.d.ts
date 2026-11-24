// renderer 전역 타입 — preload가 노출하는 window.boks
export {}

declare global {
  interface Window {
    boks: {
      platform: string
      invoke(channel: string, req?: unknown): Promise<unknown>
      on(name: string, cb: (payload: unknown) => void): () => void
      pathForFile(file: File): string
    }
  }
}
