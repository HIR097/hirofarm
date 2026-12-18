import { useState } from 'react'
import { buildCssVars } from './theme.js'
import { useLocalStorage } from './hooks/useLocalStorage.js'
import { useIsMobile } from './hooks/useIsMobile.js'
import { PAGE_TITLES } from './data.js'
import Sidebar from './components/Sidebar.jsx'
import Header from './components/Header.jsx'
import SettingsModal from './components/SettingsModal.jsx'
import Calendar from './pages/Calendar.jsx'
import Calories from './pages/Calories.jsx'
import Body from './pages/Body.jsx'
import Scratchpad from './pages/Scratchpad.jsx'
import English from './pages/English.jsx'
import Schedule from './pages/Schedule.jsx'
import Goals from './pages/Goals.jsx'
import Holdem from './pages/Holdem.jsx'
import Crypto from './pages/Crypto.jsx'
import Cook from './pages/Cook.jsx'
import Wishlist from './pages/Wishlist.jsx'

// 첫 화면. 예전엔 'home'(대시보드)이었으나 그 탭을 없애서 칼로리를 기본으로 둔다.
const DEFAULT_TAB = 'home'   // 2026-09-04 홈(달력 + 오늘 할 일 + 칼로리 + 2027 플랜)

export default function App() {
  // ── persisted UI state (mirrors hy_theme / hy_accent) ──
  const [theme, setTheme] = useLocalStorage('hy_theme', 'light')
  const [accent, setAccent] = useLocalStorage('hy_accent', 'mono')
  // 사이드바 메뉴 표시/숨김 — 숨긴 항목 key 목록 (콤마 구분)
  const [hiddenStr, setHiddenStr] = useLocalStorage('hy_menu_hidden', '')
  const hiddenMenus = hiddenStr ? hiddenStr.split(',') : []
  const toggleMenu = (key) =>
    setHiddenStr(
      (hiddenMenus.includes(key) ? hiddenMenus.filter((k) => k !== key) : [...hiddenMenus, key]).join(','),
    )

  // ── session state ──
  const [tab, setTab] = useState(DEFAULT_TAB)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false) // 모바일 사이드바

  const isMobile = useIsMobile()

  const isDark = theme === 'dark'
  const toggleTheme = () => setTheme(isDark ? 'light' : 'dark')

  // 삭제된 탭이 localStorage 등에 남아 있어도 빈 화면이 되지 않도록 보정
  const [title, sub] = PAGE_TITLES[tab] || PAGE_TITLES[DEFAULT_TAB]

  return (
    <div
      className="hy-life"
      style={{
        ...buildCssVars(theme, accent),
        // 기업(IGIS) 화면과 같은 바탕: 밝은 회색 위 흰 면, 옅은 선 (다크는 기존 그대로)
        ...(isDark ? null : { '--bg': '#f2f4f6', '--bg2': '#f7f8fa', '--line': '#e5e8eb', '--text': '#191f28', '--text-2': '#6b7684', '--text-3': '#aeb5bc' }),
        // 글씨·간격을 한 단계 줄여 한 화면에 더 많이 보이게 한다 (모바일은 그대로) — 기업 화면과 같은 비율
        zoom: isMobile ? 1 : 0.84,
        fontVariantNumeric: 'tabular-nums',
        display: 'flex',
        height: '100%',
        width: '100%',
        background: 'var(--bg)',
        fontFamily: "'Pretendard Variable', -apple-system, Helvetica, Arial, sans-serif",
        color: 'var(--text)',
        overflow: 'hidden',
        // 홈 화면 앱(standalone)에서 상태바 밑까지 배경을 깔고, 내용은 그 안쪽에서 시작.
        // 하단 홈 인디케이터 여백은 스크롤 영역 안쪽 padding 으로 줘서 목록이 화면 끝까지 내려가게 한다
        paddingTop: 'env(safe-area-inset-top)',
      }}
    >
      <Sidebar
        tab={tab}
        onNavigate={setTab}
        onOpenSettings={() => setSettingsOpen(true)}
        mobile={isMobile}
        drawerOpen={drawerOpen}
        onCloseDrawer={() => setDrawerOpen(false)}
        hidden={hiddenMenus}
      />

      {/* 모바일 드로어 뒤 배경 */}
      {isMobile && drawerOpen && (
        <div
          onClick={() => setDrawerOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 70 }}
        />
      )}

      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <Header
          title={title}
          sub={sub}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          mobile={isMobile}
          onOpenMenu={() => setDrawerOpen(true)}
        />

        <div
          key={tab}
          className="hy-in"
          style={{
            flex: 1,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            padding: isMobile
              ? '4px 14px calc(32px + env(safe-area-inset-bottom))'
              : '6px 28px calc(36px + env(safe-area-inset-bottom))',
          }}
        >
          {tab === 'calendar' && <Calendar />}
          {tab === 'calorie' && <Calories />}
          {tab === 'body' && <Body />}
          {tab === 'scratch' && <Scratchpad />}
          {tab === 'english' && <English />}
          {tab === 'home' && <Schedule />}
          {tab === 'goals' && <Goals />}
          {tab === 'holdem' && <Holdem />}
          {tab === 'crypto' && <Crypto />}
          {tab === 'cook' && <Cook />}
          {tab === 'wish' && <Wishlist />}
        </div>
      </main>

      {/* 기업 화면과 같은 움직임 — 탭 전환 시 아래에서 올라오고, 버튼은 누를 때 살짝 눌린다 */}
      <style>{`@keyframes hyUp{from{opacity:0;transform:translateY(16px) scale(.97)}}
.hy-in{animation:hyUp .42s cubic-bezier(.2,.8,.2,1) backwards}
.hy-life button{transition:transform .12s cubic-bezier(.2,.8,.2,1),background .15s,color .15s}
.hy-life button:active{transform:scale(.93)}`}</style>

      {settingsOpen && (
        <SettingsModal
          accent={accent}
          onPickAccent={setAccent}
          onToggleTheme={toggleTheme}
          hiddenMenus={hiddenMenus}
          onToggleMenu={toggleMenu}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}
