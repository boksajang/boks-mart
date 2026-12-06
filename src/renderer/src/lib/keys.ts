// 키 입력 판별 — 한글 조합 중 Enter는 글자 확정용이라 제출·확정으로 보지 않는다 (macOS Chromium은 조합 중 Enter를 한 번 더 보낸다)
export function isEnterKey(e: { key: string; nativeEvent: KeyboardEvent }): boolean {
  return e.key === 'Enter' && !e.nativeEvent.isComposing
}
