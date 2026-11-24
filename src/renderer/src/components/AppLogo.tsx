// 앱 고유 아이콘 — 녹색 라운드 사각 + 택배 상자 + 체크 (resources/icon.svg와 동일 디자인)
export function AppLogo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" style={{ flex: 'none', display: 'block' }}>
      <defs>
        <linearGradient id="bm-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#14D96C" />
          <stop offset="1" stopColor="#02A84B" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#bm-g)" />
      <path d="M32 13 L50 22 L50 42 L32 51 L14 42 L14 22 Z" fill="#05200F" fillOpacity="0.92" />
      <path d="M14 22 L32 31 L50 22" fill="none" stroke="#14D96C" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M32 31 L32 51" stroke="#14D96C" strokeWidth="2.6" />
      <path d="M23 17.5 L41 26.5" stroke="#14D96C" strokeOpacity="0.55" strokeWidth="2.2" />
      <path d="M38.5 41.5 l3.6 3.6 l7.4 -8.2" fill="none" stroke="#ffffff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
