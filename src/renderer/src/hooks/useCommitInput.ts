// 입력칸 공용 동작 — Enter·포커스 이동 시 저장, Esc 되돌리기(저장 안 함)
// Esc 직후 blur가 같은 이벤트 안에서 일어나므로, 되돌리기는 ref로 표시해 onBlur에서 저장을 건너뛴다
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { isEnterKey } from '@/lib/keys'

export function useCommitInput(value: string, onCommit: (v: string) => void, normalize: (s: string) => string = (s) => s.trim()) {
  const [text, setText] = useState(value)
  const cancel = useRef(false)
  useEffect(() => setText(value), [value])
  return {
    value: text,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setText(e.target.value),
    onBlur: () => {
      const next = normalize(text)
      if (!cancel.current && next !== normalize(value)) onCommit(next)
      else setText(value)
      cancel.current = false
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (isEnterKey(e)) e.currentTarget.blur()
      if (e.key === 'Escape') {
        e.stopPropagation()
        cancel.current = true
        e.currentTarget.blur()
      }
    }
  }
}
