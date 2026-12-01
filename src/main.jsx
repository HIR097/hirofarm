import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { ensureUnlocked, getMode } from './lib/gate.js'

// App 을 정적으로 import 하지 않고 잠금 해제 뒤에 동적으로 불러온다.
// ES 모듈은 import 시점에 본문이 즉시 실행되므로, 정적으로 걸어두면
// data 모듈들이 window.__HY_DATA__ 가 채워지기 전에 값을 읽어 빈 데이터로 굳는다.
ensureUnlocked()
  // 잠금 화면 왼쪽에서 고른 쪽(개인/기업)을 연다
  .then(() => (getMode() === 'work' ? import('./work/WorkApp.jsx') : import('./App.jsx')))
  .then(({ default: App }) => {
    createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    )
  })
