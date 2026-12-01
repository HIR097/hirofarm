import { getMode, setMode } from '../lib/gate.js'

// 개인 ↔ 기업 전환 — 두 화면의 헤더에 항상 떠 있다.
export default function ModeSwitch() {
  const mode = getMode()
  const item = (key, text) => (
    <button
      onClick={() => mode !== key && setMode(key)}
      style={{
        border: 0,
        borderRadius: 999,
        padding: '7px 14px',
        fontSize: 13,
        fontWeight: 700,
        letterSpacing: key === 'work' ? '.06em' : 0,
        fontFamily: 'inherit',
        cursor: mode === key ? 'default' : 'pointer',
        background: mode === key ? 'var(--accent)' : 'transparent',
        color: mode === key ? 'var(--accent-text)' : 'var(--text-2)',
      }}
    >
      {text}
    </button>
  )
  return (
    <div style={{ display: 'flex', flex: 'none', padding: 3, borderRadius: 999, background: 'var(--surface)', border: '1px solid var(--line)', boxShadow: 'var(--shadow)' }}>
      {item('personal', '개인')}
      {item('work', 'IGIS')}
    </div>
  )
}
