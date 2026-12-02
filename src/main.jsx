import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { ensureUnlocked, getMode } from './lib/gate.js'

// 아이폰 홈 화면 앱: 키보드를 닫거나 앱으로 돌아온 뒤 WebKit 이 화면 높이를 줄인 채로 굳어
// 하단에 검은 띠가 남는 버그가 있다 → 높이가 줄어 있으면 #root 를 한 번 숨겼다 보여 강제로 다시 잰다
if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
  let maxH = window.innerHeight
  const heal = () => {
    window.scrollTo(0, 0)
    if (maxH - window.innerHeight <= 4) return
    const el = document.getElementById('root')
    el.style.display = 'none'
    void el.offsetHeight
    el.style.display = ''
  }
  // 키보드가 내려가는 애니메이션이 150ms 보다 길 때가 있어 몇 번 나눠서 다시 잰다
  const healSoon = () => [150, 450, 900].forEach((ms) => setTimeout(heal, ms))
  window.addEventListener('resize', () => { maxH = Math.max(maxH, window.innerHeight); healSoon() })
  window.visualViewport?.addEventListener('resize', healSoon)
  document.addEventListener('focusout', healSoon)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) healSoon() })
  window.addEventListener('pageshow', healSoon)
}

// App 을 정적으로 import 하지 않고 잠금 해제 뒤에 동적으로 불러온다.
// ES 모듈은 import 시점에 본문이 즉시 실행되므로, 정적으로 걸어두면
// data 모듈들이 window.__HY_DATA__ 가 채워지기 전에 값을 읽어 빈 데이터로 굳는다.
ensureUnlocked()
  // 주소가 /?igis 면 법인(IGIS) 화면, 아니면 원래의 개인 화면을 연다
  .then(() => {
    if (getMode() !== 'work') return import('./App.jsx')
    document.title = 'IGIS 업무현황'
    return import('./work/WorkApp.jsx')
  })
  .then(({ default: App }) => {
    createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    )
  })
