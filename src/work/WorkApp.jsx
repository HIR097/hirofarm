import { useMemo, useState, useEffect, useRef } from 'react'
import { buildCssVars } from '../theme.js'
import { useLocalStorage } from '../hooks/useLocalStorage.js'
import { useIsMobile } from '../hooks/useIsMobile.js'
import { lockNow } from '../lib/gate.js'
import ModeSwitch from '../components/ModeSwitch.jsx'
import { IconSun, IconMoon } from '../components/icons.jsx'
import { downloadDocx } from './docx.js'
import { getApiKey } from '../lib/foodAI.js'
import * as sync from '../lib/sync.js'

// 기업 페이지 — 왼쪽 업무현황 · 자산개요, 오른쪽 패널에 대화창 · 알림 센터.
// 데이터는 secure/work.js (암호화), 내가 누른 판단·답변은 이 브라우저 localStorage 에 둔다.

const DATA = (typeof window !== 'undefined' && window.__HY_DATA__?.work) || {
  lanes: [], funds: [], board: [], schedule: [], inbox: [], protocol: { fund: [], add: [], skip: [], next: [] },
}
const LANE = Object.fromEntries(DATA.lanes.map((l) => [l.id, l.label]))

const RED = 'var(--urgent)' // 급함 — 이지스 버건디 (다크에서는 밝게)
const AMBER = '#d98a00'
const BLUE = '#3b9eff'
const MONO = 'inherit' // 고정폭 글꼴은 쓰지 않는다 (숫자는 tabular-nums)
const DOW = '일월화수목금토'

const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const fromYmd = (s) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6

// 주기표에서 그 날짜에 걸리는 항목. day 31 은 말일로 본다.
function scheduleOn(date, retired = {}) {
  const m = date.getMonth() + 1
  const last = new Date(date.getFullYear(), m, 0).getDate()
  return DATA.schedule.filter(
    // dow 가 있으면 매주 그 요일(0=일 … 3=수), 없으면 매월 day 일 (31 = 말일)
    (s) => !retired[s.id] && (s.months.length === 0 || s.months.includes(m)) && (s.dow != null ? date.getDay() === s.dow : Math.min(s.day, last) === date.getDate()),
  )
}

// ── 기기 간 동기화용: 상태에서 바뀐 칸 찾기·덮어쓰기 ──
// 칸 = [필드] 또는 [필드, 키]. 배열 필드(added·needs)는 항목 id 가 키, 객체 필드(status·edits 등)는 속성 이름이 키.
const DIRTY = 'hy_work_dirty'
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function diffPaths(a = {}, b = {}) {
  const out = []
  for (const f of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const va = a?.[f]
    const vb = b?.[f]
    if (same(va, vb)) continue
    if (Array.isArray(va) || Array.isArray(vb)) {
      const ma = new Map((va || []).map((x) => [x?.id, x]))
      const mb = new Map((vb || []).map((x) => [x?.id, x]))
      for (const id of new Set([...ma.keys(), ...mb.keys()])) if (!same(ma.get(id), mb.get(id))) out.push([f, id])
    } else if (isMap(va || {}) && isMap(vb || {})) {
      for (const k of new Set([...Object.keys(va || {}), ...Object.keys(vb || {})])) if (!same(va?.[k], vb?.[k])) out.push([f, k])
    } else out.push([f])
  }
  return out
}
// base 를 복사해 paths 에 해당하는 칸만 src 의 값으로 바꾼다 (src 에 없으면 지운다)
function applyPaths(base, src, paths) {
  const r = { ...(base || {}) }
  for (const [f, k] of paths) {
    if (k === undefined) {
      if (src && f in src) r[f] = src[f]
      else delete r[f]
    } else if (Array.isArray(src?.[f]) || Array.isArray(r[f])) {
      const item = (src?.[f] || []).find((x) => x?.id === k)
      const arr = [...(r[f] || [])]
      const at = arr.findIndex((x) => x?.id === k)
      if (at >= 0) item ? (arr[at] = item) : arr.splice(at, 1)
      else if (item) arr.push(item)
      r[f] = arr
    } else {
      const m = { ...(r[f] || {}) }
      if (src?.[f] && k in src[f]) m[k] = src[f][k]
      else delete m[k]
      r[f] = m
    }
  }
  return r
}
function readDirty() {
  try {
    return JSON.parse(localStorage.getItem(DIRTY)) || []
  } catch {
    return []
  }
}
function writeDirty(list) {
  try {
    localStorage.setItem(DIRTY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}
function markDirty(paths) {
  if (!paths.length) return
  const have = new Set(readDirty().map((x) => JSON.stringify(x)))
  writeDirty([...readDirty(), ...paths.filter((x) => !have.has(JSON.stringify(x)))])
}

function useStore(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) || initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* ignore */
    }
  }, [key, value])
  return [value, setValue]
}

const btn = (kind) => ({
  border: kind === 'solid' ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: kind === 'solid' ? 'var(--accent)' : 'var(--surface)',
  color: kind === 'solid' ? 'var(--accent-text)' : 'var(--text)',
  borderRadius: 10,
  padding: '7px 13px',
  fontSize: 13,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
})
const cardBox = {
  background: 'var(--surface)',
  border: '1px solid var(--line)',
  borderRadius: 14,
  boxShadow: '0 1px 2px rgba(20,25,50,.05)',
  padding: 16,
}
const label = { fontSize: 11.5, fontWeight: 700, color: 'var(--text-3)' }
const chip = (color, bg) => ({
  fontSize: 11.5,
  fontWeight: 700,
  fontVariantNumeric: 'tabular-nums',
  padding: '2px 7px',
  borderRadius: 6,
  color,
  background: bg,
  whiteSpace: 'nowrap',
})

function DueChip({ due, today }) {
  if (!due) return null
  const d = fromYmd(due)
  const late = due < ymd(today)
  return (
    <span style={chip(late ? RED : BLUE, late ? 'var(--urgent-bg)' : 'rgba(59,158,255,.14)')}>
      {late ? '기한 지남 ' : '~'}
      {md(d)}
    </span>
  )
}

// 히로 — 주황색 말랑이 캐릭터 (직접 그린 SVG). 대화창·공지·자료 요청 창의 프로필로 쓴다
function Hiro({ size = 30 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" style={{ flex: 'none', filter: 'drop-shadow(0 2px 3px rgba(0,0,0,.18))' }} aria-label="히로">
      <defs>
        <radialGradient id="hiroG" gradientUnits="userSpaceOnUse" cx="26" cy="20" r="46">
          <stop offset="0" stopColor="#ffb561" />
          <stop offset="1" stopColor="#f47b16" />
        </radialGradient>
      </defs>
      <g fill="url(#hiroG)">
        <circle cx="21" cy="21" r="15" />
        <circle cx="43" cy="21" r="15" />
        <circle cx="21" cy="43" r="15" />
        <circle cx="43" cy="43" r="15" />
        <rect x="16" y="16" width="32" height="32" />
      </g>
      <ellipse cx="25" cy="33" rx="4.2" ry="6.4" fill="#231a14" />
      <ellipse cx="39" cy="33" rx="4.2" ry="6.4" fill="#231a14" />
      <circle cx="26.3" cy="30.4" r="1.5" fill="#fff" />
      <circle cx="40.3" cy="30.4" r="1.5" fill="#fff" />
    </svg>
  )
}

const STATUS = {
  todo: { label: '할 일', color: 'var(--text)', bg: 'var(--surface2)' },
  wait: { label: '회신 대기', color: AMBER, bg: 'rgba(217,138,0,.13)' },
  done: { label: '완료', color: 'var(--text-3)', bg: 'var(--surface2)' },
}
// 동그라미는 할 일 ↔ 회신 대기만 오간다. 완료는 사라지는 동작이라 따로 '완료' 버튼으로 한다
const NEXT_STATUS = { todo: 'wait', wait: 'todo', done: 'todo' }

// 회신 초안 + 첨부 목록 + 다음 액션
function NextAction({ item, compact }) {
  const [copied, setCopied] = useState(false)
  if (!item.next?.length && !item.draft) return null
  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed var(--line)' }}>
      {item.next?.length > 0 && (
        <>
          <div style={label}>다음 액션</div>
          <ol style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
            {item.next.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ol>
        </>
      )}
      {item.attach?.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={label}>첨부할 파일</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {item.attach.map((a) => (
              <span key={a} style={{ ...chip('var(--text-2)', 'var(--surface2)'), fontFamily: 'inherit', fontSize: 12 }}>
                📎 {a}
              </span>
            ))}
          </div>
        </div>
      )}
      {item.draft && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ ...label, flex: 1 }}>회신 초안</div>
            <button
              style={{ ...btn(), padding: '4px 10px', fontSize: 12 }}
              onClick={() => navigator.clipboard?.writeText(item.draft).then(() => setCopied(true))}
            >
              {copied ? '복사됨' : '복사'}
            </button>
            <button
              style={{ ...btn(), padding: '4px 10px', fontSize: 12 }}
              onClick={() => downloadDocx(`회신초안_${(item.title || item.subject).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40)}.docx`, item.draft)}
            >
              docx 받기
            </button>
          </div>
          <pre
            style={{
              margin: '6px 0 0',
              padding: 12,
              borderRadius: 10,
              background: 'var(--surface2)',
              fontFamily: 'inherit',
              fontSize: 13,
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              maxHeight: compact ? 180 : 320,
              overflowY: 'auto',
            }}
          >
            {item.draft}
          </pre>
        </div>
      )}
    </div>
  )
}

// ── 업무현황 ─────────────────────────────────────────────────
// 카드 수정 폼 — 제목·메모(한 줄에 하나)·기한·펀드
function CardEditor({ card, onSave, onCancel }) {
  const [f, setF] = useState({ title: card.title, notes: (card.notes || []).join('\n'), due: card.due || '', fund: card.fund, urgent: !!card.urgent })
  const field = { width: '100%', border: '1px solid var(--line)', background: 'var(--surface2)', color: 'var(--text)', borderRadius: 9, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', lineHeight: 1.5, outline: 'none', resize: 'vertical' }
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = () => f.title.trim() && onSave({ title: f.title.trim(), notes: f.notes.split('\n').map((n) => n.trim()).filter(Boolean), due: f.due || null, fund: f.fund, urgent: f.urgent })
  // Enter = 저장, Shift+Enter = 줄바꿈, Esc = 취소. 한글 조합 중의 Enter 는 글자 확정이라 넘긴다
  const onKey = (e) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      save()
    } else if (e.key === 'Escape') onCancel()
  }
  return (
    <div onKeyDown={onKey} style={{ ...cardBox, padding: 13, borderRadius: 13, boxShadow: 'none', borderColor: 'var(--text)', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <textarea rows={2} value={f.title} onChange={set('title')} style={{ ...field, fontWeight: 600 }} placeholder="제목" autoFocus />
      <textarea rows={Math.max(3, f.notes.split('\n').length)} value={f.notes} onChange={set('notes')} style={field} placeholder="메모 — 한 줄에 하나씩 (줄바꿈은 Shift+Enter)" />
      <div style={{ display: 'flex', gap: 8 }}>
        <input type="date" value={f.due} onChange={set('due')} style={{ ...field, flex: 1 }} />
        <select value={f.fund} onChange={set('fund')} style={{ ...field, flex: 1, appearance: 'auto' }}>
          {DATA.lanes.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
        <label style={{ flex: 1, display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: f.urgent ? RED : 'var(--text-2)', fontWeight: f.urgent ? 700 : 500, cursor: 'pointer' }}>
          <input type="checkbox" checked={f.urgent} onChange={(e) => setF({ ...f, urgent: e.target.checked })} />
          급함 (그룹장 지시 등)
        </label>
        <button style={{ ...btn(), padding: '5px 12px' }} onClick={onCancel}>
          취소
        </button>
        <button
          style={{ ...btn('solid'), padding: '5px 12px' }}
          onClick={save}
        >
          저장
        </button>
      </div>
    </div>
  )
}

function Board({ cards, today, retired, onCycle, onDelete, onEdit, onAdd, onMove }) {
  const [drag, setDrag] = useState(null) // 끌고 있는 카드 id
  const [over, setOver] = useState(null) // 놓으려는 자리 (카드 id 또는 'lane:열id')
  const [editing, setEditing] = useState(null)
  const [adding, setAdding] = useState(null) // 새 카드를 넣을 펀드 열 id
  const [picking, setPicking] = useState(false) // 오른쪽 아래 + 를 눌러 펀드를 고르는 중
  const [filter, setFilter] = useState('all')
  const [open, setOpen] = useState(null)
  const live = cards.filter((c) => c.status !== 'done')
  // 급한 카드 = 급함 표시(그룹장 지시 등) · 제목에 중요/긴급 · 기한이 내일까지(지난 것 포함) → 빨간 굵은 테두리·글씨, 열 맨 위
  const t = ymd(today)
  const soon = ymd(addDays(today, 1))
  // 회신 대기 카드는 내가 할 일이 없으므로 급함에서 빼고, 흐리게 해서 열 맨 아래로 보낸다
  const isWait = (c) => (c.status === 'wait' ? 1 : 0)
  const isUrgent = (c) => (!isWait(c) && (c.urgent || /중요|긴급/.test(c.title) || (c.due && c.due <= soon)) ? 1 : 0)
  // 공지 — 오늘 챙길 것: 주기표의 오늘 항목, 기한 지남·오늘·내일 카드, 급함 카드
  const notice = [
    ...scheduleOn(today, retired).map((s) => ({ k: s.id, tag: '오늘 · 주기', text: s.title + (s.direct ? ' — 직접 지급' : ''), red: !!s.direct })),
    ...live
      .filter(isUrgent)
      .sort((a, b) => (a.due || '9').localeCompare(b.due || '9'))
      .map((c) => ({
        k: c.id,
        tag: !c.due || c.due > soon ? '급함' : c.due < t ? `기한 지남 ${md(fromYmd(c.due))}` : c.due === t ? '오늘까지' : '내일까지',
        text: `[${LANE[c.fund]}] ${c.title}`,
        red: true,
      })),
  ]
  // 손으로 옮긴 카드는 rank 를 갖는다. 안 옮긴 카드는 기한순으로 뒤에 선다(같은 값이면 기한 비교로 넘어간다)
  const rankOf = (c) => (typeof c.rank === 'number' ? c.rank : 1e6)
  // 카드를 다른 카드 앞(before) 또는 열 맨 끝에 놓는다. 급함 묶음은 항상 위라 그 안에서만 순서가 바뀐다
  const drop = (laneId, list, before) => {
    if (!drag || drag === before?.id) return
    const rest = list.filter((c) => c.id !== drag)
    const i = before ? rest.findIndex((c) => c.id === before.id) : rest.length
    // 열 전체에 0,1,2… 로 다시 매겨 저장한다 — 중간에 끼워 넣어도 순서가 흔들리지 않는다
    const ids = [...rest.slice(0, i).map((c) => c.id), drag, ...rest.slice(i).map((c) => c.id)]
    onMove(laneId, ids)
    setDrag(null)
    setOver(null)
  }
  const lanes = DATA.lanes.filter((l) => (filter === 'all' ? cards.some((c) => c.fund === l.id) : l.id === filter))

  return (
    <div>
      <style>{`.hy-card{transition:transform .16s cubic-bezier(.2,.8,.2,1),box-shadow .16s,background .16s;border-radius:0}
.hy-card:hover{transform:translateX(4px) scale(1.012);background:var(--surface)!important;box-shadow:0 8px 22px rgba(20,25,50,.13);border-radius:10px;z-index:2}
.hy-dot:hover{background:color-mix(in srgb, var(--accent) 10%, transparent)!important}
.hy-dot:hover span{transform:scale(1.15)}
.hy-card .hy-act{opacity:0;transition:opacity .15s}
.hy-card:hover .hy-act{opacity:1}
@media (hover:none){.hy-card .hy-act{opacity:1}}`}</style>
      {/* 공지 + 펀드 필터는 스크롤해도 위에 붙어 있다 */}
      <div style={{ position: 'sticky', top: -6, zIndex: 20, background: 'var(--bg)', margin: '0 -6px', padding: '6px 6px 2px' }}>
      <div style={{ ...cardBox, padding: '14px 18px', marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: notice.length ? 8 : 0 }}>
          <span style={{ alignSelf: 'center', display: 'flex' }}><Hiro size={58} /></span>
          <span style={{ fontSize: 18, fontWeight: 800 }}>히로의 오늘 할 일</span>
          <span style={{ font: `600 11px ${MONO}`, color: 'var(--text-3)' }}>{md(today)}</span>
          {!notice.length && <span style={{ fontSize: 13, color: 'var(--text-2)' }}>오늘·내일 기한이거나 급한 건이 없어.</span>}
        </div>
        {notice.map((n) => (
          <div key={n.k} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '4px 0', fontSize: 13.5, lineHeight: 1.45 }}>
            <span style={{ ...chip(n.red ? RED : 'var(--text-2)', n.red ? 'var(--urgent-bg)' : 'var(--surface2)'), flex: 'none' }}>{n.tag}</span>
            <span style={{ fontWeight: n.red ? 700 : 500, color: n.red ? RED : 'var(--text)' }}>{n.text}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, margin: '2px 0 14px', alignItems: 'center' }}>
        {[{ id: 'all', label: '전체' }, ...DATA.lanes.filter((l) => cards.some((c) => c.fund === l.id))].map((l) => (
          <button
            key={l.id}
            onClick={() => setFilter(l.id)}
            style={{ ...btn(filter === l.id ? 'solid' : ''), borderRadius: 999, padding: '6px 13px', fontSize: 12.5 }}
          >
            {l.label}
            {l.id !== 'all' && (
              <span style={{ opacity: 0.6, marginLeft: 6 }}>{live.filter((c) => c.fund === l.id).length}</span>
            )}
          </button>
        ))}
        <div style={{ flex: 1 }} />
      </div>
      </div>

      {/* 업무 추가 — 오른쪽 아래 동그라미. 누르면 공용/펀드를 고르고, 고르면 입력 창이 뜬다 */}
      {picking && <div onClick={() => setPicking(false)} style={{ position: 'fixed', inset: 0, zIndex: 49 }} />}
      <div style={{ position: 'fixed', right: 26, bottom: 'calc(26px + env(safe-area-inset-bottom))', zIndex: 50, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 10 }}>
        {picking && (
          <div style={{ ...cardBox, padding: 8, display: 'flex', flexDirection: 'column', gap: 2, minWidth: 190 }}>
            <div style={{ ...label, padding: '6px 10px 4px' }}>어디에 추가할까</div>
            {DATA.lanes.filter((l) => l.id !== 'me').map((l) => (
              <button
                key={l.id}
                onClick={() => {
                  setPicking(false)
                  setAdding(l.id)
                }}
                style={{ ...btn(), border: 0, boxShadow: 'none', textAlign: 'left', padding: '8px 10px', fontWeight: l.id === 'common' ? 700 : 500 }}
              >
                {l.label}
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => setPicking(!picking)}
          aria-label="업무 추가"
          style={{ width: 56, height: 56, borderRadius: 999, border: 0, background: 'var(--accent)', color: 'var(--accent-text)', fontSize: 28, lineHeight: 1, cursor: 'pointer', boxShadow: '0 8px 24px rgba(0,0,0,.28)', transform: picking ? 'rotate(45deg)' : 'none', transition: 'transform .18s' }}
        >
          +
        </button>
      </div>
      {adding && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 90, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div className="hy-pop" style={{ width: 440, maxWidth: '100%' }}>
            <CardEditor
              key={adding}
              card={{ title: '', notes: [], fund: adding }}
              onCancel={() => setAdding(null)}
              onSave={(card) => {
                onAdd(card)
                setAdding(null)
              }}
            />
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(290px,1fr))', gap: '26px 30px', alignItems: 'start' }}>
        {lanes.map((lane) => {
          const list = cards
            .filter((c) => c.fund === lane.id && c.status !== 'done')
            .sort((a, b) => isWait(a) - isWait(b) || isUrgent(b) - isUrgent(a) || rankOf(a) - rankOf(b) || (a.due || '9').localeCompare(b.due || '9'))
          return (
            <section
              key={lane.id}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                if (e.target === e.currentTarget) setOver('lane:' + lane.id)
              }}
              onDrop={(e) => {
                e.preventDefault()
                drop(lane.id, list, null)
              }}
              style={{ minHeight: 90, borderRadius: 10, outline: over === 'lane:' + lane.id ? '1.5px dashed var(--accent)' : 'none', outlineOffset: 4 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 2px 9px', borderBottom: '2px solid var(--text)' }}>
                <span style={{ fontSize: 16, fontWeight: 800, letterSpacing: '-.02em' }}>{lane.label}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-3)', flex: 1 }}>{list.length}</span>
                <button onClick={() => setAdding(lane.id)} title="이 펀드에 새 카드" style={{ border: 0, background: 'transparent', color: 'var(--text-3)', fontSize: 19, lineHeight: 1, cursor: 'pointer', padding: '0 4px', fontFamily: 'inherit' }}>
                  +
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {list.length === 0 && <div style={{ fontSize: 13, color: 'var(--text-3)', padding: '12px 4px' }}>남은 업무 없음</div>}
                {list.map((c, ci) => {
                  const s = STATUS[c.status]
                  const hasMore = c.next?.length || c.draft
                  if (editing === c.id)
                    return (
                      <CardEditor
                        key={c.id}
                        card={c}
                        onCancel={() => setEditing(null)}
                        onSave={(patch) => {
                          onEdit(c.id, patch)
                          setEditing(null)
                        }}
                      />
                    )
                  return (
                    <div
                      key={c.id}
                      className={'hy-card hy-in' + (isUrgent(c) ? ' urgent' : '')}
                      draggable
                      title="눌러서 수정 · 끌어서 이동"
                      onClick={(e) => {
                        // 카드 어디를 눌러도 수정 창이 열린다 (상태·삭제 같은 버튼과 펼친 초안 영역은 제외)
                        if (e.target.closest('button, pre, select, input')) return
                        setEditing(c.id)
                      }}
                      onDragStart={(e) => {
                        setDrag(c.id)
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onDragEnd={() => {
                        setDrag(null)
                        setOver(null)
                      }}
                      onDragOver={(e) => {
                        if (!drag) return
                        e.preventDefault()
                        e.stopPropagation()
                        setOver(c.id)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        drop(lane.id, list, c)
                      }}
                      style={{ position: 'relative', padding: '11px 10px 11px 12px', borderBottom: '1px solid var(--line)', borderLeft: `3px solid ${isUrgent(c) ? RED : 'transparent'}`, background: isUrgent(c) ? 'var(--urgent-bg)' : 'transparent', cursor: 'pointer', animationDelay: Math.min(ci, 12) * 30 + 'ms', opacity: drag === c.id ? 0.4 : isWait(c) ? 0.45 : 1, ...(over === c.id && drag !== c.id ? { boxShadow: `0 -2px 0 ${BLUE}` } : null) }}
                    >
                      <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start' }}>
                        <button
                          onClick={() => onCycle(c.id, NEXT_STATUS[c.status])}
                          title={isWait(c) ? '회신 대기 — 누르면 다시 할 일로' : '할 일 — 누르면 회신 대기로'}
                          aria-label={s.label}
                          className="hy-dot"
                          // 보이는 동그라미는 16px 그대로, 눌리는 범위는 사방 9px 넓힌 34px (음수 여백으로 자리는 그대로)
                          style={{ flex: 'none', width: 34, height: 34, margin: '-7px -9px -9px -9px', padding: 0, border: 0, background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 999 }}
                        >
                          <span style={{ width: 16, height: 16, borderRadius: 999, boxSizing: 'border-box', border: `1.8px solid ${isUrgent(c) ? RED : isWait(c) ? 'var(--text-3)' : 'var(--accent)'}`, background: isWait(c) ? 'var(--text-3)' : 'transparent', transition: 'transform .12s' }} />
                        </button>
                        <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: isUrgent(c) ? 800 : 600, color: isUrgent(c) ? RED : 'var(--text)', lineHeight: 1.45, letterSpacing: '-.01em' }}>{c.title}</div>
                        {c.due && (
                          <span style={{ flex: 'none', fontSize: 12, fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginTop: 2, color: BLUE }}>
                            {c.due < ymd(today) && <span style={{ color: isWait(c) ? 'var(--text-3)' : RED }}>지남 </span>}
                            {md(fromYmd(c.due))}
                          </span>
                        )}
                      </div>
                      {c.notes?.length > 0 && (
                        <ul style={{ margin: '5px 0 0 25px', padding: 0, listStyle: 'none', fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
                          {c.notes.map((n, i) => (
                            <li key={i} style={{ display: 'flex', gap: 6 }}>
                              <span style={{ color: 'var(--text-3)' }}>·</span>
                              <span>{n}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {/* 꼬리표와 동작 — 꼬리표는 있을 때만, 삭제·초안 버튼은 마우스를 올렸을 때만 보인다 */}
                      <div className="hy-act" style={{ position: 'absolute', right: 8, bottom: 7, display: 'flex', gap: 4, background: 'var(--surface)', borderRadius: 7, padding: '1px 3px' }}>
                        <button onClick={() => onCycle(c.id, 'done')} title="끝난 업무 — 화면에서 사라지고 기록만 남습니다" style={{ border: 0, background: 'transparent', color: 'var(--accent)', fontWeight: 800, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', padding: '1px 5px' }}>
                          완료
                        </button>
                        <button onClick={() => onDelete(c)} title="카드 삭제" style={{ border: 0, background: 'transparent', color: RED, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', padding: '1px 5px' }}>
                          삭제
                        </button>
                      </div>
                      {(isWait(c) || c.urgent || c.fromMail || hasMore) && (
                      <div style={{ display: 'flex', gap: 8, margin: '5px 84px 0 25px', alignItems: 'center', fontSize: 12 }}>
                        {isWait(c) ? <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>회신 대기</span> : null}
                        {c.urgent && <span style={{ color: RED, fontWeight: 800 }}>급함</span>}
                        {c.fromMail && <span style={{ color: 'var(--text-3)' }}>메일에서</span>}
                        <div style={{ flex: 1 }} />
                        {hasMore && (
                          <button onClick={() => setOpen(open === c.id ? null : c.id)} style={{ border: 0, background: 'transparent', color: 'var(--accent)', fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}>
                            {open === c.id ? '접기' : c.draft ? '회신 초안 ›' : '다음 액션 ›'}
                          </button>
                        )}
                      </div>
                      )}
                      {open === c.id && <NextAction item={c} compact />}
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

// ── 자산개요 ─────────────────────────────────────────────────
function Funds({ mobile }) {
  const [sel, setSel] = useState(DATA.funds[0]?.id)
  const fund = DATA.funds.find((f) => f.id === sel)
  if (!fund) return null
  return (
    <div style={{ display: 'flex', flexDirection: mobile ? 'column' : 'row', gap: 16, alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', flexDirection: mobile ? 'row' : 'column', flexWrap: 'wrap', gap: 6, width: mobile ? '100%' : 210, flex: 'none' }}>
        {DATA.funds.map((f) => (
          <button
            key={f.id}
            onClick={() => setSel(f.id)}
            style={{ ...btn(sel === f.id ? 'solid' : ''), textAlign: 'left', padding: mobile ? '7px 12px' : '11px 14px', borderRadius: 12 }}
          >
            {f.short}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, minWidth: 0, width: '100%' }}>
        <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 12 }}>{fund.name}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(330px,1fr))', gap: 14, alignItems: 'start' }}>
          {fund.groups.map(([g, items]) => (
            <div key={g} style={cardBox}>
              <div style={{ ...label, marginBottom: 8 }}>{g}</div>
              {items.map(([k, v]) => (
                <div key={k} style={{ display: 'flex', gap: 12, padding: '7px 0', borderTop: '1px solid var(--line)', fontSize: 13 }}>
                  <span style={{ width: 96, flex: 'none', color: 'var(--text-2)' }}>{k}</span>
                  <span style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere' }}>{v}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── 알림 센터 ────────────────────────────────────────────────
// macOS 알림 센터처럼 오른쪽에 쌓이는 유리 카드. 누르면 펼쳐져 판단·회신 초안이 나온다.
const SKIP_REASONS = ['단순 참조(CC)', '이미 처리한 건', '내 업무 아님', '광고·알림']
const LANE_ICON = {
  common: ['공용', '#71717a'], busan: ['부산', '#0ea5e9'], gasan: ['가산', '#7c5cff'], igis372: ['372', '#f59e0b'],
  igis149: ['149', '#ec4899'], igis416: ['416', '#22c55e'], igis125: ['125', '#ef4444'], igis30: ['30', '#14b8a6'],
  iig24tf: ['석남', '#a16207'],
}
const VERDICT = { add: '올리려고 해', skip: '안 올려도 될 것 같아', ask: '너한테 시킨 일인지 확인해 줘' }
const glass = {
  background: 'color-mix(in srgb, var(--surface) 74%, transparent)',
  backdropFilter: 'blur(22px)',
  WebkitBackdropFilter: 'blur(22px)',
  border: '1px solid color-mix(in srgb, var(--text) 9%, transparent)',
  borderRadius: 22,
  boxShadow: '0 6px 22px rgba(0,0,0,.10)',
}
const clamp = (n) => ({ display: '-webkit-box', WebkitLineClamp: n, WebkitBoxOrient: 'vertical', overflow: 'hidden' })

function noticeTime(date, today) {
  const [d, t] = date.split(' ')
  if (d === ymd(today) && t) {
    const [h, m] = t.split(':').map(Number)
    return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(m)}`
  }
  const p = d.split('-')
  return p.length === 3 ? `${+p[1]}/${+p[2]}` : d
}

function Notices({ today, inbox, decisions, onAdd, onSkip, onUndo }) {
  const [open, setOpen] = useState(null)
  const [fundPick, setFundPick] = useState({})
  const [copied, setCopied] = useState(false)
  const pending = inbox.filter((m) => !decisions[m.id])
  const decided = inbox.filter((m) => decisions[m.id])

  const exportLog = () => {
    const lines = decided.map((m) => {
      const d = decisions[m.id]
      return `${m.subject} | 제안 ${VERDICT[m.verdict]}·${LANE[m.fund]} → 내 판단 ${d.d === 'add' ? '올림·' + LANE[d.fund] : '안 올림·' + d.reason}`
    })
    navigator.clipboard?.writeText(lines.join('\n')).then(() => setCopied(true))
  }
  const small = { ...btn(), padding: '5px 11px', fontSize: 12.5, borderRadius: 999 }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '4px 14px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '6px 6px 12px' }}>
        <span style={{ fontSize: 21, fontWeight: 700, flex: 1 }}>알림 센터</span>
        <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{pending.length ? `판단 기다리는 메일 ${pending.length}건` : '새 알림 없음'}</span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {pending.map((m) => {
          const fund = fundPick[m.id] || m.fund
          const [icon, color] = LANE_ICON[fund] || LANE_ICON.common
          const isOpen = open === m.id
          return (
            <div key={m.id} style={{ ...glass, padding: '13px 15px' }}>
              <div onClick={() => setOpen(isOpen ? null : m.id)} style={{ display: 'flex', gap: 12, cursor: 'pointer', alignItems: 'flex-start' }}>
                <div style={{ width: 40, height: 40, flex: 'none', borderRadius: 11, background: color, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12.5, fontWeight: 700, marginTop: 2 }}>
                  {icon}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, lineHeight: 1.4, ...(isOpen ? null : clamp(2)) }}>{m.subject}</div>
                    <span style={{ fontSize: 12, color: 'var(--text-3)', whiteSpace: 'nowrap', marginTop: 2 }}>{noticeTime(m.date, today)}</span>
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 2, color: 'var(--text-2)', ...(isOpen ? null : clamp(3)) }}>
                    {m.gist}
                    {!isOpen && (
                      <>
                        <br />
                        {m.vip ? <b style={{ color: RED }}>{m.vip} 발신 · </b> : null}
                        {LANE[fund]} · {VERDICT[m.verdict]}
                        {!m.real && ' · 예시'}
                      </>
                    )}
                  </div>
                </div>
              </div>

              {isOpen && (
                <div style={{ marginTop: 12 }}>
                  {m.vip && (
                    <div style={{ marginBottom: 10, padding: '9px 12px', borderRadius: 12, background: 'var(--urgent-bg)', color: RED, fontSize: 13, fontWeight: 700, lineHeight: 1.5 }}>
                      {m.vip}님이 너를 수신으로 보낸 메일이야. 중요한 업무 맞는지만 확인해 줘.
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    {m.from} · {m.kind} · 펀드 근거: {m.fundWhy}
                    {!m.real && ' · 예시'}
                  </div>
                  <div style={{ marginTop: 10, padding: 12, borderRadius: 14, background: 'var(--surface2)' }}>
                    <div style={label}>{m.cardId ? '회신이 왔어 — 기존 카드를 이렇게 갱신할까?' : m.verdict === 'add' ? '이렇게 업무현황에 올리려고 해' : m.verdict === 'ask' ? '너한테 시킨 일이면 이렇게 올릴게' : '안 올려도 될 것 같아 — 올린다면 이렇게'}</div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 6, lineHeight: 1.45 }}>{m.card.title}</div>
                    {m.card.notes.map((n, i) => (
                      <div key={i} style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 3, lineHeight: 1.5 }}>
                        → {n}
                      </div>
                    ))}
                    {m.card.due && (
                      <div style={{ marginTop: 8 }}>
                        <span style={chip(BLUE, 'rgba(59,158,255,.14)')}>~{md(fromYmd(m.card.due))}</span>
                      </div>
                    )}
                  </div>
                  <NextAction item={m} compact />
                  <div style={{ display: 'flex', gap: 7, marginTop: 14, flexWrap: 'wrap' }}>
                    {m.vip ? (
                      <>
                        <button style={{ ...small, background: RED, color: '#fff', borderColor: RED }} onClick={() => onAdd(m, fund, true)}>
                          중요 업무 맞아 — 급함으로 올리기
                        </button>
                        <button style={small} onClick={() => onAdd(m, fund, false)}>
                          일반으로 올리기
                        </button>
                      </>
                    ) : (
                      <button style={{ ...small, ...(m.verdict !== 'skip' ? { background: 'var(--accent)', color: 'var(--accent-text)', borderColor: 'var(--accent)' } : null) }} onClick={() => onAdd(m, fund)}>
                        {LANE[fund]}에 올리기
                      </button>
                    )}
                    <select value={fund} onChange={(e) => setFundPick({ ...fundPick, [m.id]: e.target.value })} style={{ ...small, appearance: 'auto', fontWeight: 500, maxWidth: 150 }}>
                      {DATA.lanes.filter((l) => l.id !== 'me').map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 12.5, color: 'var(--text-2)', width: '100%' }}>안 올릴 거면 이유가 뭐야? 다음부터 걸러낼게</span>
                    {SKIP_REASONS.map((r) => (
                      <button key={r} style={small} onClick={() => onSkip(m, r)}>
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {decided.length > 0 && (
        <div style={{ ...glass, padding: '12px 15px', marginTop: 16 }}>
          <div style={{ ...label, marginBottom: 4 }}>판단한 메일</div>
          {decided.map((m) => {
            const d = decisions[m.id]
            return (
              <div key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '7px 0', fontSize: 12.5 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.subject}</div>
                  <div style={{ color: 'var(--text-3)' }}>{d.d === 'add' ? `올림 · ${LANE[d.fund]}` : `안 올림 · ${d.reason}`}</div>
                </div>
                <button style={{ ...small, padding: '3px 9px', fontSize: 12 }} onClick={() => onUndo(m)}>
                  되돌리기
                </button>
              </div>
            )
          })}
        </div>
      )}

      {decided.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 18 }}>
          <button style={small} onClick={exportLog} title="내 판단 기록을 복사해 Claude 에 붙여 주면 필터를 고칩니다">
            {copied ? '복사됨' : '판단 기록 복사'}
          </button>
        </div>
      )}
    </div>
  )
}

// ── 대화창 ───────────────────────────────────────────────────
// 주기표·업무현황 기한을 보고 "했어?" 를 묻는다. 안 했다고 한 건은 7일 동안 계속 다시 묻는다.
function buildChat(today, cards, answers, pendingMail, retired = {}, mails = [], mute = {}) {
  const t = ymd(today)
  const out = [{ say: `하윤, 히로야. ${today.getMonth() + 1}월 ${today.getDate()}일 ${DOW[today.getDay()]}요일이야. 오늘 챙길 것부터 볼게.` }]
  const ask = (key, text, yes, no, extra) => out.push({ key, ask: text, yes, no, ...extra })
  const verb = (s) => (s.direct ? ['지급했어', '아직'] : ['했어', '아직'])

  // 지난 7일 중 "했어" 가 안 찍힌 주기표 항목
  for (let i = 7; i >= 1; i--) {
    const d = addDays(today, -i)
    for (const s of scheduleOn(d, retired)) {
      const key = `${s.id}@${ymd(d)}`
      if (answers[key] === 'yes') continue
      ask(key, `${md(d)} ${s.title} — ${s.direct ? '지엘가산메트로는 수탁이 없어서 네가 직접 지급하는 건인데, 지급했어?' : '이거 했어?'}`, ...verb(s), { late: true, sid: s.id })
    }
  }
  // 기한 지난 업무현황 카드
  for (const c of cards) {
    if (c.status === 'done' || !c.due || c.due >= t) continue
    ask(`${c.id}@${t}`, `[${LANE[c.fund]}] ${c.title} — ${md(fromYmd(c.due))}까지였어. 끝냈어?`, '끝냈어', '아직', { late: true, card: c.id })
  }
  // 오늘
  for (const s of scheduleOn(today, retired)) {
    ask(`${s.id}@${t}`, `오늘 ${s.title} ${s.direct ? '— 지엘가산메트로는 수탁이 없어서 네가 직접 지급하는 건이야. 지급했어?' : '하는 날이야. 했어?'}${s.note ? '\n· ' + s.note : ''}`, ...verb(s), { sid: s.id })
  }
  // 기한 전부터 챙기는 주기 업무 (예: 자산운용보고서 — 15일까지인데 10일부터 매일 묻는다). 보냈다고 하면 기한일 질문까지 같이 닫힌다
  for (const s of DATA.schedule) {
    const mo = today.getMonth() + 1
    const d = today.getDate()
    if (!s.from || retired[s.id] || (s.months.length && !s.months.includes(mo)) || d < s.from || d >= s.day) continue
    const dueKey = `${s.id}@${ymd(new Date(today.getFullYear(), mo - 1, s.day))}`
    if (answers[dueKey] === 'yes') continue
    ask(`early:${s.id}@${t}`, `${s.title} — ${s.day}일까지야 (D-${s.day - d}). 보냈어?${s.note ? '\n· ' + s.note : ''}`, '보냈어', '아직', { sid: s.id, alias: dueKey })
  }
  for (const c of cards) {
    if (c.status !== 'done' && c.due === t) ask(`${c.id}@${t}`, `[${LANE[c.fund]}] ${c.title} — 오늘까지야. 끝냈어?`, '끝냈어', '아직', { card: c.id })
  }
  // 내일 (다음 영업일까지 — 주말에 걸린 것도 같이)
  let nb = addDays(today, 1)
  const span = [nb]
  while (isWeekend(nb)) {
    nb = addDays(nb, 1)
    span.push(nb)
  }
  for (const d of span) {
    const when = ymd(d) === ymd(addDays(today, 1)) ? `내일 ${md(d)}` : md(d)
    for (const s of scheduleOn(d, retired)) {
      const wk = isWeekend(d) ? ' 주말이라 응당일 다시 확인해.' : ''
      if (!mute.prep) ask(`prep:${s.id}@${ymd(d)}`, `${when} ${s.title}${s.direct ? ' (직접 지급)' : ''} 있어.${wk} 준비됐어?`, '준비 끝', '아직', { sid: s.id })
    }
    for (const c of cards) {
      if (!mute.prep && c.status !== 'done' && c.due === ymd(d)) ask(`prep:${c.id}@${ymd(d)}`, `${when}까지 [${LANE[c.fund]}] ${c.title}. 준비됐어?`, '준비 끝', '아직')
    }
  }
  // 최종 확인 — 회신 초안이 있는데 아직 '할 일' 인 카드는 보냈는지, '회신 대기' 카드는 답이 왔는지 매일 묻는다
  for (const c of cards) {
    if (!mute.sent && c.status === 'todo' && c.draft) ask(`sent:${c.id}@${t}`, `[${LANE[c.fund]}] ${c.title} — 회신 메일 보냈어?`, '보냈어', '아직', { set: { id: c.id, status: 'wait' } })
    // '회신 왔어?' 는 묻지 않는다 — 회신은 메일 루틴이 추적하고, 오면 알림에서 카드를 갱신할지 묻는다 (26-12-02 사용자 지시)
  }
  if (out.length === 1) out.push({ say: '주기표상 오늘·내일 챙길 건 없어.' })

  // 앞으로 14일
  const soon = []
  for (let i = span.length + 1; i <= 14; i++) {
    const d = addDays(today, i)
    for (const s of scheduleOn(d, retired)) soon.push(`${md(d)} ${s.title}${s.direct ? ' · 직접 지급' : ''}${isWeekend(d) ? ' · 주말' : ''}`)
    for (const c of cards) if (c.status !== 'done' && c.due === ymd(d)) soon.push(`${md(d)} [${LANE[c.fund]}] ${c.title}`)
  }
  if (soon.length) out.push({ say: '2주 안에 오는 것들이야.', list: soon })
  // 사용자가 "이제 없는 업무" 라고 한 주기 항목 — 되살릴 수 있게 보여 준다
  const gone = DATA.schedule.filter((s) => retired[s.id])
  if (gone.length) out.push({ say: '이제 안 챙기기로 한 주기 업무야.', gone })
  // 알림에서 아직 분류(올림/안 올림)하지 않은 메일 — 하나씩 짚어 준다
  if (!mute.mail) for (const m of mails.slice(0, 8)) out.push({ say: `아직 판단 안 한 메일이야: [${LANE[m.fund] || '미분류'}] ${m.subject}`, go: 'notice' })
  if (pendingMail > mails.slice(0, 8).length) out.push({ say: `알림 센터에 메일 ${pendingMail}건이 네 판단을 기다리고 있어.`, go: 'notice' })
  return out
}

// 자유 대화 — 개인 페이지와 같은 키(hy_anthropic_key)로 브라우저에서 Anthropic API 를 직접 부른다.
// 오늘 날짜·업무현황·주기표·알림을 통째로 넘겨 그 안에서만 답하게 한다.
// AI 가 말로 받은 요청을 처리할 때 쓰는 도구. 삭제·주기 제외는 확인 창을 거친다 (WorkApp 의 act).
const AI_TOOLS = [
  {
    name: 'set_status',
    description: '업무현황 카드의 상태를 바꾼다.',
    input_schema: { type: 'object', properties: { card_id: { type: 'string' }, status: { type: 'string', enum: ['todo', 'wait', 'done'], description: 'todo 할 일, wait 회신 대기, done 완료' } }, required: ['card_id', 'status'] },
  },
  {
    name: 'add_card',
    description: '업무현황에 새 카드를 추가한다.',
    input_schema: { type: 'object', properties: { fund: { type: 'string', description: '펀드 열 id' }, title: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD, 기한이 있을 때만' }, urgent: { type: 'boolean', description: '그룹장 지시 등 급한 일이면 true' }, notes: { type: 'array', items: { type: 'string' } } }, required: ['fund', 'title'] },
  },
  {
    name: 'delete_card',
    description: '업무현황에서 카드를 삭제한다. 사용자가 확인 창에서 눌러야 반영된다.',
    input_schema: { type: 'object', properties: { card_id: { type: 'string' } }, required: ['card_id'] },
  },
  {
    name: 'answer_question',
    description: '답장 대상 질문에 했는지 여부를 기록한다. yes 는 했다/지급했다/준비됐다, no 는 아직.',
    input_schema: { type: 'object', properties: { key: { type: 'string', description: '답장 대상 질문의 key' }, answer: { type: 'string', enum: ['yes', 'no'] } }, required: ['key', 'answer'] },
  },
  {
    name: 'mute_questions',
    description: '하윤이 "이런 건 묻지 마" 라고 하면 그 종류의 질문을 끈다(다시 켤 때는 on=false). kind: sent = 회신 메일 보냈는지, prep = 내일 일정 준비됐는지, mail = 아직 판단 안 한 메일 안내.',
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['sent', 'prep', 'mail'] }, on: { type: 'boolean', description: 'true 면 끄기(묻지 않음), false 면 다시 묻기' } }, required: ['kind', 'on'] },
  },
  {
    name: 'remember_rule',
    description: '하윤이 앞으로의 일하는 방식·분류 기준·질문 방식을 바꿔 달라고 하면 그 규칙을 한 문장으로 기억한다. 도구로 바로 처리할 수 없는 요청도 여기에 남겨 둔다.',
    input_schema: { type: 'object', properties: { rule: { type: 'string' } }, required: ['rule'] },
  },
  {
    name: 'request_material',
    description: '판단하거나 일을 진행하는 데 필요한 자료(파일·메일·수치)가 없을 때 하윤에게 요청한다. 추측으로 답하지 말고 이 도구로 요청해. 요청하면 자료 요청 목록 창이 뜬다.',
    input_schema: { type: 'object', properties: { name: { type: 'string', description: '필요한 자료 이름' }, why: { type: 'string', description: '왜 필요한지 한 줄' }, related: { type: 'string', description: '관련 업무·카드 제목' } }, required: ['name', 'why'] },
  },
  {
    name: 'retire_schedule',
    description: '매각·종결 등으로 없어진 주기 업무를 주기표에서 빼 다시 묻지 않게 한다. 사용자가 확인 창에서 눌러야 반영된다.',
    input_schema: { type: 'object', properties: { schedule_id: { type: 'string' } }, required: ['schedule_id'] },
  },
]

async function askAI(talk, context) {
  const apiKey = getApiKey()
  if (!apiKey) throw new Error('AI 키가 없어. 개인 페이지 홈의 "AI 설정"에서 키를 넣어 줘.')
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: 'claude-opus-5',
      max_tokens: 1500,
      tools: AI_TOOLS,
      output_config: { effort: 'low' },
      system:
        '너는 「히로」야. 정하윤(자산운용사 자산관리 매니저)의 업무를 같이 챙기는 친구야. 반말로, 친구처럼 짧게(보통 2~5문장) 말해. ' +
        '아래 [현황]에 있는 사실만 근거로 답하고, 거기 없는 건 모른다고 해. 기한·금액·이름을 지어내지 마. ' +
        '기한이 지났거나 가까운 일, 하윤이 직접 지급해야 하는 건(지엘가산메트로는 수탁은행이 없는 SPC라 직접 지급)을 먼저 챙겨. ' +
        '하윤이 카드 상태 변경·추가·삭제나 주기 업무를 없애 달라고 하면 도구를 써서 처리해. id 는 [현황]의 (id …) 를 그대로 쓰고, 어느 건인지 애매하면 도구를 쓰지 말고 되물어. ' +
        '하윤이 질문하는 방식·기준 자체를 바꾸라고 하면("이런 건 묻지 마", "앞으로는 이렇게 해") answer_question 으로 넘기지 말고 mute_questions 나 remember_rule 로 반영하고, 어떻게 바꿨는지 말해. 네가 바로 못 바꾸는 것(메일 분류 루틴·화면 구성)은 remember_rule 로 남기고 "터미널의 Claude 에게 넘길 규칙으로 적어 뒀어" 라고 솔직히 말해. ' +
        '메시지가 [답장 대상 질문 …] 으로 시작하면 그 질문 하나에 대한 답이야. 했다/아직이면 answer_question, 매각·종결로 이제 없는 주기 업무라고 하면 retire_schedule, 카드 얘기면 set_status 등으로 그 건만 처리해. ' +
        '삭제와 주기 업무 제외는 하윤이 확인 창에서 한 번 더 눌러야 실제로 반영돼. ' +
        '마크다운 기호(#, *, 표)는 쓰지 말고 필요하면 줄바꿈과 "· " 로만 나열해.\n\n[현황]\n' +
        context,
      messages: talk.filter((t) => (t.role === 'user' || t.role === 'assistant') && !t.failed).map((t) => ({ role: t.role, content: t.api || t.text })),
    }),
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.json())?.error?.message || ''
    } catch {
      /* ignore */
    }
    throw new Error(res.status === 401 ? 'API 키가 올바르지 않아.' : `API 오류 ${res.status}${detail ? ' — ' + detail : ''}`)
  }
  const data = await res.json()
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim()
  const calls = (data.content || []).filter((b) => b.type === 'tool_use')
  if (!text && !calls.length) throw new Error('응답이 비어 있어.')
  return { text, calls }
}

function Chat({ today, setToday, cards, history, inbox, decided, mute = {}, rules = [], onDropRule, answers, onAnswer, pendingMail, onGo, talk, setTalk, retired, onRetire, onAct }) {
  const waiting = useMemo(() => inbox.filter((m) => !decided[m.id]), [inbox, decided])
  const msgs = useMemo(() => buildChat(today, cards, answers, pendingMail, retired, waiting, mute), [today, cards, answers, pendingMail, retired, waiting, mute])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [replyTo, setReplyTo] = useState(null) // 답장할 질문 (카톡 답장처럼 말풍선을 눌러 고른다)
  const box = useRef(null)
  const end = useRef(null)
  useEffect(() => {
    if (talk.length) end.current?.scrollIntoView({ block: 'end' })
  }, [talk, busy])

  const send = async () => {
    const q = text.trim()
    if (!q || busy) return
    const r = replyTo
    const next = [
      ...talk,
      r
        ? { role: 'user', text: q, quote: r.ask, api: `[답장 대상 질문: "${r.ask}" / key ${r.key}${r.sid ? ' / 주기 id ' + r.sid : ''}${r.card ? ' / 카드 id ' + r.card : ''}]\n${q}` }
        : { role: 'user', text: q },
    ]
    setTalk(next)
    setText('')
    setReplyTo(null)
    setBusy(true)
    const context = [
      `오늘: ${ymd(today)} ${DOW[today.getDay()]}요일`,
      '펀드 열 id: ' + DATA.lanes.map((l) => `${l.id}=${l.label}`).join(', '),
      '진행 중 업무:',
      ...cards.filter((c) => c.status !== 'done').map((c) => `- (id ${c.id}) [${LANE[c.fund]}] ${c.title} (${STATUS[c.status].label}${c.due ? ', 기한 ' + c.due : ''})${c.notes?.length ? ' / ' + c.notes.join(' / ') : ''}`),
      '앞으로 31일 주기표:',
      ...Array.from({ length: 32 }, (_, i) => addDays(today, i)).flatMap((d) => scheduleOn(d, retired).map((s) => `- (id ${s.id}) ${ymd(d)}(${DOW[d.getDay()]}) ${s.title}${s.direct ? ' — 직접 지급' : ''}`)),
      '오늘 물어본 것과 답:',
      ...msgs.filter((m) => m.key).map((m) => `- ${m.ask} → ${answers[m.key] === 'yes' ? m.yes : answers[m.key] === 'no' ? m.no : '답 안 함'}`),
      '하윤이 정한 규칙 (반드시 따른다):',
      '- 회신 대기 카드에 "회신 왔어?" 를 묻지 않는다. 회신은 메일 루틴이 추적하고, 오면 알림 센터에서 카드를 갱신할지 묻는다.',
      ...rules.map((r) => '- ' + r),
      '끝난 업무 기록 (화면에는 안 보임):',
      ...history,
      '판단 기다리는 메일:',
      ...inbox.slice(0, 30).map((m) => `- [${LANE[m.fund]}] ${m.subject} — ${m.gist}`),
    ].join('\n')
    try {
      const { text: reply, calls } = await askAI(next, context)
      const done = calls.map((c) => onAct(c.name, c.input || {})).filter(Boolean)
      setTalk([...next, { role: 'assistant', text: [reply, ...done.map((d) => '✓ ' + d)].filter(Boolean).join('\n') || '어느 건인지 못 찾았어. 다시 말해 줘.' }])
    } catch (e) {
      setTalk([...next.slice(0, -1), { role: 'user', text: q, failed: true }, { role: 'error', text: e.message }])
    }
    setBusy(false)
  }

  const bot = { alignSelf: 'flex-start', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px 16px 16px 16px' }
  const me = { alignSelf: 'flex-end', background: 'var(--accent)', color: 'var(--accent-text)', borderRadius: '16px 4px 16px 16px' }
  const bubble = { padding: '10px 13px', fontSize: 13.5, lineHeight: 1.55, maxWidth: '88%', whiteSpace: 'pre-wrap' }
  const open = msgs.filter((m) => m.key && !answers[m.key]).length
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 16px 10px' }}>
        <Hiro size={38} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14.5, fontWeight: 700 }}>히로</div>
          <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{open ? `답 안 한 질문 ${open}개` : '오늘 질문은 다 답했어'}</div>
        </div>
        <input
          type="date"
          value={ymd(today)}
          onChange={(e) => e.target.value && setToday(fromYmd(e.target.value))}
          title="다른 날짜 기준으로 보기"
          style={{ ...btn(), padding: '5px 8px', fontSize: 12, fontWeight: 500 }}
        />
      </div>
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 14px 14px' }}>
        {msgs.map((m, i) => {
          if (!m.key)
            return (
              <div key={i} className="hy-pop" style={{ ...bubble, ...bot }}>
                {m.say}
                {m.list && (
                  <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-2)' }}>
                    {m.list.map((l) => (
                      <div key={l}>· {l}</div>
                    ))}
                  </div>
                )}
                {m.gone?.map((g) => (
                  <div key={g.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12.5, color: 'var(--text-2)' }}>
                    <span style={{ flex: 1 }}>· {g.title}</span>
                    <button style={{ ...btn(), padding: '3px 9px', fontSize: 12 }} onClick={() => onRetire(g.id, false)}>
                      되살리기
                    </button>
                  </div>
                ))}
                {m.go && (
                  <div style={{ marginTop: 8 }}>
                    <button style={{ ...btn(), padding: '5px 11px', fontSize: 12.5 }} onClick={() => onGo(m.go)}>
                      보러 가기
                    </button>
                  </div>
                )}
              </div>
            )
          const a = answers[m.key]
          return (
            <div key={m.key} style={{ display: 'contents' }}>
              <div
                onClick={(e) => {
                  if (e.target.closest('button')) return
                  setReplyTo(m)
                  box.current?.focus()
                }}
                title="눌러서 이 질문에 답장"
                style={{ ...bubble, ...bot, cursor: 'pointer', borderColor: replyTo?.key === m.key ? BLUE : m.late && !a ? RED : 'var(--line)' }}
              >
                {m.ask}
                {!a && (
                  <div style={{ display: 'flex', gap: 7, marginTop: 9 }}>
                    <button style={{ ...btn('solid'), padding: '6px 14px' }} onClick={() => onAnswer(m, 'yes')}>
                      {m.yes}
                    </button>
                    <button style={{ ...btn(), padding: '6px 14px' }} onClick={() => onAnswer(m, 'no')}>
                      {m.no}
                    </button>
                    {m.sid && (
                      <button
                        style={{ ...btn(), padding: '6px 10px', border: 0, background: 'transparent', color: 'var(--text-3)', fontWeight: 500 }}
                        title="매각·종결 등으로 이 주기 업무가 없어졌으면 누르세요. 다시 묻지 않습니다"
                        onClick={() => onRetire(m.sid, true)}
                      >
                        이제 없는 업무
                      </button>
                    )}
                  </div>
                )}
              </div>
              {a && (
                <>
                  <div style={{ ...bubble, ...me, cursor: 'pointer' }} title="눌러서 답 취소" onClick={() => onAnswer(m, null)}>
                    {a === 'yes' ? m.yes : m.no}
                  </div>
                  <div style={{ ...bubble, ...bot }}>{a === 'yes' ? '좋아, 체크해 둘게.' : '알겠어. 내일 다시 물어볼게, 잊지 마.'}</div>
                </>
              )}
            </div>
          )
        })}
        {rules.length > 0 && (
          <div className="hy-pop" style={{ ...bubble, ...bot }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <b style={{ flex: 1 }}>내가 기억하는 규칙</b>
              <button style={{ ...btn(), padding: '3px 9px', fontSize: 12 }} title="터미널의 Claude 에게 붙여 주면 메일 루틴·화면에도 반영합니다" onClick={() => navigator.clipboard?.writeText(rules.map((r) => '- ' + r).join('\n'))}>
                복사
              </button>
            </div>
            {rules.map((r, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 6, fontSize: 12.5, color: 'var(--text-2)' }}>
                <span style={{ flex: 1 }}>· {r}</span>
                <button style={{ ...btn(), padding: '2px 8px', fontSize: 12 }} onClick={() => onDropRule(i)}>
                  지우기
                </button>
              </div>
            ))}
          </div>
        )}
        {talk.map((t, i) => (
          <div key={'t' + i} className="hy-pop" style={{ ...bubble, ...(t.role === 'user' ? me : bot), ...(t.role === 'error' ? { color: RED } : null), opacity: t.failed ? 0.6 : 1 }}>
            {t.quote && <div style={{ fontSize: 12, opacity: 0.7, borderLeft: '2px solid currentColor', paddingLeft: 7, marginBottom: 5 }}>{t.quote}</div>}
            {t.text}
          </div>
        ))}
        {busy && <div style={{ ...bubble, ...bot, color: 'var(--text-3)' }}>생각 중…</div>}
        <div ref={end} />
      </div>
      {replyTo && (
        <div style={{ flex: 'none', display: 'flex', gap: 8, alignItems: 'center', padding: '8px 14px', borderTop: '1px solid var(--line)', fontSize: 12.5, color: 'var(--text-2)' }}>
          <div style={{ flex: 1, minWidth: 0, borderLeft: `2px solid ${BLUE}`, paddingLeft: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <b style={{ color: BLUE }}>답장</b> {replyTo.ask}
          </div>
          <button type="button" style={{ ...btn(), padding: '2px 8px', fontSize: 12 }} onClick={() => setReplyTo(null)}>
            ✕
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
        style={{ flex: 'none', display: 'flex', gap: 8, padding: '10px 14px calc(14px + env(safe-area-inset-bottom))', borderTop: '1px solid var(--line)' }}
      >
        <input
          ref={box}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={replyTo ? '이 질문에 답장 — 예: 매각돼서 이제 안 해도 돼' : '뭐든 물어봐 — 이번 주 뭐가 급해?'}
          style={{ flex: 1, minWidth: 0, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', borderRadius: 999, padding: '10px 15px', fontSize: 14, fontFamily: 'inherit', outline: 'none' }}
        />
        <button type="submit" disabled={busy} style={{ ...btn('solid'), borderRadius: 999, opacity: busy ? 0.5 : 1 }}>
          보내기
        </button>
      </form>
    </>
  )
}

// ── 셸 ──────────────────────────────────────────────────────
const TABS = [
  ['board', '업무현황', '펀드별 진행 업무를 한눈에'],
  ['funds', '자산개요', '펀드별 기본 정보'],
]

export default function WorkApp() {
  const [theme, setTheme] = useLocalStorage('hy_theme', 'light')
  const [accent] = useLocalStorage('hy_accent', 'mono')
  const mobile = useIsMobile(980)
  const [tab, setTab] = useState('board')
  const [sideOpen, setSideOpen] = useLocalStorage('hy_work_side', 'open') // 왼쪽 메뉴 여닫이
  const [chatOpen, setChatOpen] = useState(false) // 오른쪽에서 밀려 나오는 패널 (화면을 밀지 않고 위에 덮는다)
  const [panel, setPanel] = useState('chat') // 오른쪽 패널: chat 대화 · notice 알림 센터
  const [talk, setTalk] = useState([]) // AI 와 주고받은 말 (새로 고치면 비운다)
  const [today, setToday] = useState(() => new Date())
  // status: 카드 상태 덮어쓰기 · added: 알람함에서 올린 카드 · inbox: 메일별 판단 · answers: 대화창 답
  const [st, setSt] = useStore('hy_work_state', { status: {}, added: [], inbox: {}, answers: {} })

  // 내가 바꾼 칸만 원격에 올린다 — 바뀐 칸(dirty)을 기억해 두었다가 원격 최신값 위에 그 칸만 덮어 올린다.
  // 그래서 오래 열어 둔 기기에서 하나를 눌러도 다른 기기에서 바꾼 내용을 지우지 않는다.
  const stRef = useRef(st)
  stRef.current = st
  const stamp = useRef('')
  const change = (fn) => {
    setSt((prev) => {
      const next = typeof fn === 'function' ? fn(prev) : fn
      markDirty(diffPaths(prev, next))
      return next
    })
  }
  // 잘못 눌렀을 때 — 방금 한 일을 한 번 되돌릴 수 있게 직전 상태를 잡아 두고 아래에 알림을 띄운다
  const [undo, setUndo] = useState(null) // { text, prev }
  const changeU = (text, fn) => {
    setUndo({ text, prev: st, at: Date.now() })
    change(fn)
  }
  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(null), 8000)
    return () => clearTimeout(t)
  }, [undo])
  const [synced, setSynced] = useState(sync.isConfigured() && sync.isLoggedIn())
  const [syncInfo, setSyncInfo] = useState('') // 마지막 동기화 시각 또는 실패 사유

  // 기기 간 동기화 — 개인 페이지와 같은 Supabase 로그인. 들어올 때·화면으로 돌아올 때·1분마다 받아오고, 바꾸면 바로 올린다.
  // 실패해도 꺼 버리지 않고 30초 뒤 다시 시도한다.
  const busy = useRef(false)
  const syncNow = useRef(null)
  syncNow.current = async () => {
    if (!synced || busy.current) return
    busy.current = true
    try {
      stamp.current = stamp.current || localStorage.getItem('hy_work_stamp') || ''
      const row = await sync.pull('work_state')
      const sent = readDirty()
      if (!sent.length) {
        if (row && Date.parse(row.updatedAt) > (Date.parse(stamp.current) || 0)) {
          stamp.current = row.updatedAt
          localStorage.setItem('hy_work_stamp', row.updatedAt)
          setSt((cur) => applyPaths(row.value, cur, readDirty()))
        }
      } else {
        const merged = applyPaths(row?.value || {}, stRef.current, sent)
        const now = new Date().toISOString()
        await sync.push('work_state', merged, now)
        stamp.current = now
        localStorage.setItem('hy_work_stamp', now)
        const sentKeys = new Set(sent.map((x) => JSON.stringify(x)))
        writeDirty(readDirty().filter((x) => !sentKeys.has(JSON.stringify(x))))
        setSt((cur) => applyPaths(merged, cur, readDirty()))
      }
      setSyncInfo(`동기화 ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`)
    } catch (e) {
      setSyncInfo(`동기화 실패 — 30초 뒤 다시 (${String(e.message || e).slice(0, 40)})`)
      setTimeout(() => syncNow.current(), 30000)
    } finally {
      busy.current = false
    }
  }
  useEffect(() => {
    if (!synced) return
    const run = () => syncNow.current()
    run()
    const t = setInterval(run, 60000)
    const onVis = () => document.visibilityState === 'visible' && run()
    window.addEventListener('focus', run)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', run)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [synced])
  useEffect(() => {
    if (!synced || !readDirty().length) return
    const t = setTimeout(() => syncNow.current(), 700)
    return () => clearTimeout(t)
  }, [st, synced])

  // 새 메일 — 배포된 암호문을 2분마다 다시 받아 알림 목록이 늘었는지 본다
  const [inbox, setInbox] = useState(DATA.inbox)
  useEffect(() => {
    const t = setInterval(async () => {
      try {
        await window.HyCrypto.runScript('/enc/work.js.enc?t=' + Date.now())
        const fresh = window.__HY_DATA__?.work?.inbox || []
        setInbox((old) => {
          const had = new Set(old.map((m) => m.id))
          const added = fresh.filter((m) => !had.has(m.id))
          if (!added.length && fresh.length === old.length) return old
          if (added.length && typeof Notification !== 'undefined' && Notification.permission === 'granted')
            added.forEach((m) => new Notification(`[${LANE[m.fund] || '메일'}] ${m.subject}`, { body: m.gist }))
          return fresh
        })
      } catch {
        /* 오프라인 등 — 다음 주기에 */
      }
    }, 120000)
    return () => clearInterval(t)
  }, [])

  // 삭제처럼 되돌리기 어려운 일은 확인 창을 한 번 거친다
  // 자료 요청 목록 — 메일 루틴(work.js needs)과 히로(대화 중 요청)가 채운다. 받았다고 체크하면 줄이 지워진다
  const [needsOpen, setNeedsOpen] = useState(false)
  const needs = [...(DATA.needs || []), ...(st.needs || [])]
  const needsLeft = needs.filter((n) => !st.needDone?.[n.id]).length
  const [confirms, setConfirms] = useState([])
  const askConfirm = (text, yes, run) => setConfirms((q) => [...q, { text, yes, run }])

  const cards = useMemo(
    () => [...DATA.board, ...st.added].filter((c) => !st.removed?.[c.id]).map((c) => ({ ...c, ...st.edits?.[c.id], status: st.status[c.id] || c.status })),
    [st.status, st.added, st.removed, st.edits],
  )
  // 끝냈거나 삭제한 업무의 짧은 기록 — 최근 80건
  const history = [
    ...cards.filter((c) => c.status === 'done').map((c) => [st.doneAt?.[c.id] || '', `- (id ${c.id}) [${LANE[c.fund]}] ${c.title} — 완료 ${st.doneAt?.[c.id] || '날짜 모름'}`]),
    ...Object.values(st.removed || {}).filter((r) => r?.title).map((r) => [r.t, `- [${LANE[r.fund] || ''}] ${r.title} — 삭제 ${r.t}`]),
  ]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 80)
    .map((x) => x[1])
  const pendingMail = inbox.filter((m) => !st.inbox[m.id]).length
  // 아직 알림 패널에서 못 본 새 메일 — 버튼이 깜빡이고 탭 제목이 바뀐다
  const unseen = inbox.filter((m) => !st.inbox[m.id] && !st.seen?.[m.id])
  useEffect(() => {
    if (!unseen.length) return
    if (chatOpen && panel === 'notice') {
      change((s) => ({ ...s, seen: { ...s.seen, ...Object.fromEntries(unseen.map((m) => [m.id, true])) } }))
      return
    }
    const base = document.title
    let on = false
    const t = setInterval(() => {
      on = !on
      document.title = on ? `● 새 메일 ${unseen.length}건` : base
    }, 1000)
    return () => {
      clearInterval(t)
      document.title = base
    }
  }, [unseen.length, chatOpen, panel])
  // 버튼 배지 = 답 안 한 질문 + 판단 기다리는 메일
  const todo = pendingMail + buildChat(today, cards, st.answers, 0, st.retired, [], st.mute).filter((m) => m.key && !st.answers[m.key]).length
  // 완료한 카드는 화면에서 사라지고, 언제 끝냈는지만 남긴다 (AI 가 나중에 물으면 답할 수 있게)
  const setStatus = (id, status) =>
    changeU(`「${cards.find((c) => c.id === id)?.title || ''}」 → ${STATUS[status].label}${status === 'done' ? ' (화면에서 사라짐)' : ''}`, (s) => ({ ...s, status: { ...s.status, [id]: status }, doneAt: status === 'done' ? { ...s.doneAt, [id]: ymd(new Date()) } : s.doneAt }))

  const addFromMail = (m, fund, urgent) =>
    changeU(`메일 「${m.subject}」 → ${LANE[fund]}에 올림`, (s) => ({
      ...s,
      inbox: { ...s.inbox, [m.id]: { d: 'add', fund } },
      ...(m.cardId
        ? {
            // 회신 대기 카드에 답이 온 경우 등 — 새 카드를 만들지 않고 그 카드를 갱신하고 '할 일' 로 되돌린다
            edits: { ...s.edits, [m.cardId]: { ...s.edits?.[m.cardId], ...m.card, fund, ...(urgent == null ? null : { urgent }), next: m.next, draft: m.draft, attach: m.attach } },
            status: { ...s.status, [m.cardId]: 'todo' },
          }
        : { added: [...s.added, { id: 'a_' + m.id, fund, status: 'todo', fromMail: true, ...m.card, ...(urgent == null ? null : { urgent }), next: m.next, draft: m.draft, attach: m.attach }] }),
    }))
  const skipMail = (m, reason) => changeU(`메일 「${m.subject}」 안 올림`, (s) => ({ ...s, inbox: { ...s.inbox, [m.id]: { d: 'skip', reason } } }))
  const undoMail = (m) =>
    change((s) => {
      const inbox = { ...s.inbox }
      delete inbox[m.id]
      return { ...s, inbox, added: s.added.filter((c) => c.id !== 'a_' + m.id) }
    })
  // 삭제한 카드는 제목·펀드·날짜만 남긴다
  const removeCard = (id) => {
    const c = cards.find((x) => x.id === id)
    changeU(`「${c?.title || ''}」 삭제함`, (s) => ({ ...s, removed: { ...s.removed, [id]: { t: ymd(new Date()), title: c?.title || '', fund: c?.fund || '' } } }))
  }
  // AI 가 요청한 동작. 바로 해도 되는 건 하고, 삭제·주기 제외는 확인 창에 올린다. 한 일을 문장으로 돌려준다.
  const act = (name, a) => {
    const card = cards.find((c) => c.id === a.card_id)
    if (name === 'set_status' && card && STATUS[a.status]) {
      setStatus(card.id, a.status)
      return `「${card.title}」 → ${STATUS[a.status].label}`
    }
    if (name === 'add_card' && LANE[a.fund] && a.title) {
      const id = 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
      change((s) => ({ ...s, added: [...s.added, { id, fund: a.fund, title: a.title, due: /^\d{4}-\d{2}-\d{2}$/.test(a.due || '') ? a.due : undefined, notes: Array.isArray(a.notes) ? a.notes : [], urgent: !!a.urgent, status: 'todo' }] }))
      return `[${LANE[a.fund]}] 「${a.title}」 추가`
    }
    if (name === 'delete_card' && card) {
      askConfirm(`「${card.title}」 카드를 업무현황에서 삭제합니다.`, '삭제', () => removeCard(card.id))
      return `「${card.title}」 삭제 — 확인 창에서 눌러 줘`
    }
    if (name === 'answer_question' && a.key && (a.answer === 'yes' || a.answer === 'no')) {
      const cid = a.key.replace(/^prep:/, '').split('@')[0]
      answer({ key: a.key, card: !a.key.startsWith('prep:') && cards.some((c) => c.id === cid) ? cid : null }, a.answer)
      return a.answer === 'yes' ? '했다고 체크' : '아직으로 체크 — 내일 다시 물어볼게'
    }
    if (name === 'mute_questions' && ['sent', 'prep', 'mail'].includes(a.kind)) {
      change((s) => ({ ...s, mute: { ...s.mute, [a.kind]: !!a.on } }))
      const what = { sent: '회신 보냈는지', prep: '내일 준비됐는지', mail: '미판단 메일 안내' }[a.kind]
      return a.on ? `'${what}' 질문은 이제 안 물어볼게` : `'${what}' 질문 다시 물어볼게`
    }
    if (name === 'remember_rule' && a.rule) {
      change((s) => ({ ...s, rules: [...(s.rules || []), a.rule] }))
      return `규칙으로 기억: ${a.rule}`
    }
    if (name === 'request_material' && a.name) {
      change((s) => ({ ...s, needs: [...(s.needs || []), { id: 'n_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: a.name, why: a.why || '', ref: a.related || '', date: ymd(new Date()), by: '히로' }] }))
      setNeedsOpen(true)
      return `자료 요청: ${a.name}`
    }
    const sch = DATA.schedule.find((x) => x.id === a.schedule_id)
    if (name === 'retire_schedule' && sch) {
      askConfirm(`주기 업무 「${sch.title}」을(를) 주기표에서 빼고 앞으로 묻지 않습니다.`, '빼기', () => retire(sch.id, true))
      return `주기 업무 「${sch.title}」 제외 — 확인 창에서 눌러 줘`
    }
    return null
  }
  const retire = (sid, on) => changeU(on ? '주기 업무를 뺐어' : '주기 업무를 되살렸어', (s) => ({ ...s, retired: { ...s.retired, [sid]: on } }))
  const answer = (m, v) =>
    change((s) => {
      const answers = { ...s.answers }
      if (v) answers[m.key] = v
      // 기한 전에 미리 '보냈어' 라고 한 주기 업무는 기한일 질문도 같이 닫는다
      if (m.alias && v === 'yes') answers[m.alias] = 'yes'
      else delete answers[m.key]
      // "끝냈어" 라고 답한 카드는 업무현황에서도 완료로 바꾼다
      // '보냈어' → 회신 대기, '왔어' → 다시 할 일 (m.set), '끝냈어' → 완료 (m.card)
      const status = v !== 'yes' ? s.status : m.set ? { ...s.status, [m.set.id]: m.set.status } : m.card ? { ...s.status, [m.card]: 'done' } : s.status
      const doneAt = m.card && v === 'yes' ? { ...s.doneAt, [m.card]: ymd(new Date()) } : s.doneAt
      return { ...s, answers, status, doneAt }
    })

  const [, title, sub] = TABS.find((x) => x[0] === tab)
  const nav = (key, text, badge) => (
    <div
      key={key}
      onClick={() => setTab(key)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: mobile ? '8px 13px' : '11px 13px',
        borderRadius: mobile ? 999 : 13,
        cursor: 'pointer',
        fontSize: 14,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        background: tab === key ? 'var(--accent)' : 'transparent',
        color: tab === key ? 'var(--accent-text)' : 'var(--text-2)',
      }}
    >
      <span style={{ flex: 1 }}>{text}</span>
      {badge > 0 && <span style={chip('#fff', RED)}>{badge}</span>}
    </div>
  )
  const side = (text, onClick) => (
    <div onClick={onClick} style={{ padding: '10px 13px', borderRadius: 13, cursor: 'pointer', fontSize: 13.5, color: 'var(--text-2)' }}>
      {text}
    </div>
  )

  // 헤더 오른쪽 동그라미 버튼 (대화 · 알림) — 테마 버튼과 같은 모양, 오른쪽 위에 건수 배지
  // 답 안 한 질문이 있으면 20분마다 히로가 먼저 말을 건다 — 대화 패널을 열고, 권한이 있으면 시스템 알림도 띄운다
  const openQ = todo - pendingMail
  const [nudge, setNudge] = useState(false)
  useEffect(() => {
    if (!openQ) return setNudge(false)
    const t = setInterval(() => {
      setNudge(true)
      if (!confirms.length && !needsOpen && !document.hidden) {
        setPanel('chat')
        setChatOpen(true)
      } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('히로', { body: `아직 답 안 한 확인이 ${openQ}개 있어.` })
      }
    }, 20 * 60000)
    return () => clearInterval(t)
  }, [openQ, confirms.length, needsOpen])
  const round = (name, icon, badge, key, blink) => (
    <button
      key={key}
      aria-label={name}
      title={name}
      onClick={() => {
        setPanel(key)
        setChatOpen(true)
        if (key === 'chat') setNudge(false)
        if (key === 'notice' && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission()
      }}
      style={{ position: 'relative', width: mobile ? 36 : 42, height: mobile ? 36 : 42, flex: 'none', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--surface)', boxShadow: 'var(--shadow)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text)', animation: blink ? 'hyBlink 1s ease-in-out infinite' : 'none' }}
    >
      {icon}
      {badge > 0 && (
        <span style={{ position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 999, background: RED, color: '#fff', font: `700 11px ${MONO}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{badge}</span>
      )}
    </button>
  )
  const seg = (key, text, badge) => (
    <button
      onClick={() => {
        setPanel(key)
        // 새 메일이 오면 시스템 알림도 띄울 수 있게 처음 한 번 권한을 묻는다
        if (key === 'notice' && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission()
      }}
      style={{ ...btn(panel === key ? 'solid' : ''), flex: 1, borderRadius: 999, padding: '7px 10px', display: 'flex', gap: 7, justifyContent: 'center', alignItems: 'center' }}
    >
      {text}
      {badge > 0 && <span style={chip('#fff', RED)}>{badge}</span>}
    </button>
  )
  const chat = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 6, padding: '18px 14px 10px' }}>
        {seg('chat', '히로')}
        {seg('notice', '알림', pendingMail)}
        <button style={{ ...btn(), borderRadius: 999 }} onClick={() => setChatOpen(false)} aria-label="패널 닫기">
          ✕
        </button>
      </div>
      {panel === 'chat' ? (
        <Chat today={today} setToday={setToday} cards={cards} history={history} inbox={inbox} decided={st.inbox} mute={st.mute} rules={st.rules} onDropRule={(i) => change((s) => ({ ...s, rules: (s.rules || []).filter((_, k) => k !== i) }))} onAct={act} answers={st.answers} onAnswer={answer} pendingMail={pendingMail} onGo={setPanel} talk={talk} setTalk={setTalk} retired={st.retired} onRetire={retire} />
      ) : (
        <Notices today={today} inbox={inbox} decisions={st.inbox} onAdd={addFromMail} onSkip={skipMail} onUndo={undoMail} />
      )}
    </div>
  )

  return (
    <div
      className="hy-work"
      style={{
        ...buildCssVars(theme, accent),
        // 이지스 남색을 강조색으로, 급함은 버건디. 바탕은 토스처럼 밝은 회색 위 흰 면
        ...(theme === 'dark'
          ? { '--accent': '#a9b6ea', '--accent-text': '#0e1124', '--urgent': '#f0739a', '--urgent-bg': 'rgba(240,115,154,.13)' }
          : { '--accent': '#2D375A', '--accent-text': '#ffffff', '--urgent': '#8C1D40', '--urgent-bg': 'rgba(140,29,64,.07)', '--bg': '#f2f4f6', '--bg2': '#f7f8fa', '--line': '#e5e8eb', '--text': '#191f28', '--text-2': '#6b7684', '--text-3': '#aeb5bc' }),
        // 엑셀처럼 한 화면에 많이 보이게 전체를 줄인다 (모바일은 그대로)
        zoom: mobile ? 1 : 0.84,
        display: 'flex',
        height: '100%',
        width: '100%',
        background: 'var(--bg)',
        color: 'var(--text)',
        fontFamily: "'Pretendard Variable', -apple-system, Helvetica, Arial, sans-serif",
        overflow: 'hidden',
        paddingTop: 'env(safe-area-inset-top)',
      }}
    >
      {/* 왼쪽 메뉴 — 접을 때 폭이 0으로 줄며 밀려 들어간다. 안쪽은 폭을 고정해 글자가 찌그러지지 않게 한다 */}
      {!mobile && (
        <aside
          style={{
            width: sideOpen === 'open' ? 220 : 0,
            flex: 'none',
            overflow: 'hidden',
            borderRight: sideOpen === 'open' ? '1px solid var(--line)' : '0 solid transparent',
            background: 'var(--bg2)',
            transition: 'width .28s cubic-bezier(.2,.8,.2,1)',
          }}
        >
          <div style={{ width: 220, height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', padding: '24px 16px', transform: sideOpen === 'open' ? 'none' : 'translateX(-220px)', transition: 'transform .28s cubic-bezier(.2,.8,.2,1)' }}>
          <div style={{ padding: '4px 8px 18px' }}>
            <span style={{ fontSize: 15, fontWeight: 800, letterSpacing: '.12em' }}>HIRO</span>
            <span style={{ ...label, marginLeft: 8 }}>IGIS</span>
            <button onClick={() => setSideOpen('closed')} title="메뉴 접기" style={{ ...btn(), float: 'right', padding: '2px 8px', fontSize: 13 }}>
              ‹
            </button>
          </div>
          <nav style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {nav('board', '업무현황')}
            {nav('funds', '자산개요')}
          </nav>
          <div style={{ flex: 1 }} />
          <div style={{ padding: '4px 13px', fontSize: 11.5, color: 'var(--text-3)' }}>{synced ? syncInfo || '기기 간 동기화 켜짐' : '동기화 꺼짐 — 개인 페이지 설정에서 로그인'}</div>
          {side('잠그기', lockNow)}
          </div>
        </aside>
      )}

      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <header style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 12, padding: mobile ? '14px 14px 8px' : '22px 28px 14px' }}>
          {!mobile && sideOpen !== 'open' && (
            <button onClick={() => setSideOpen('open')} title="메뉴 펼치기" style={{ ...btn(), padding: '8px 11px' }}>
              ☰
            </button>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1 style={{ margin: 0, fontSize: mobile ? 20 : 27, fontWeight: 700, letterSpacing: '-.02em' }}>{title}</h1>
            {!mobile && <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 3 }}>{sub}</div>}
          </div>
          <ModeSwitch />
          <button
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label="테마 전환"
            style={{ width: mobile ? 36 : 42, height: mobile ? 36 : 42, flex: 'none', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--surface)', boxShadow: 'var(--shadow)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text)' }}
          >
            {theme === 'dark' ? <IconSun /> : <IconMoon />}
          </button>
          <button
            aria-label="자료 요청 목록"
            title="히로가 요청한 자료"
            onClick={() => setNeedsOpen(true)}
            style={{ position: 'relative', width: mobile ? 36 : 42, height: mobile ? 36 : 42, flex: 'none', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--surface)', boxShadow: 'var(--shadow)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="4" width="14" height="17" rx="2.5" />
              <path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h3" />
            </svg>
            {needsLeft > 0 && (
              <span style={{ position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 999, background: RED, color: '#fff', font: `700 11px ${MONO}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{needsLeft}</span>
            )}
          </button>
          {round(
            '히로와 대화',
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 8.9 8.9 0 0 1-3.6-.8L3 20.5l1.6-4.6A8 8 0 0 1 3.5 11.5 8.4 8.4 0 0 1 12 3.2a8.4 8.4 0 0 1 9 8.3z" />
            </svg>,
            todo - pendingMail,
            'chat',
            nudge,
          )}
          {round(
            '알림',
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.7 21a2 2 0 0 1-3.4 0" />
            </svg>,
            pendingMail,
            'notice',
            unseen.length > 0,
          )}
        </header>
        {mobile && (
          <nav style={{ flex: 'none', display: 'flex', gap: 6, padding: '0 14px 10px', overflowX: 'auto' }}>
            {nav('board', '업무현황')}
            {nav('funds', '자산개요')}
          </nav>
        )}
        <div key={tab} className="hy-in" style={{ flex: 1, overflowY: 'auto', padding: mobile ? '4px 14px calc(32px + env(safe-area-inset-bottom))' : '6px 28px 36px' }}>
          {tab === 'board' && <Board cards={cards} today={today} retired={st.retired} onMove={(laneId, ids) => change((s) => ({ ...s, edits: { ...s.edits, ...Object.fromEntries(ids.map((id, i) => [id, { ...s.edits?.[id], fund: laneId, rank: i }])) } }))} onCycle={setStatus} onAdd={(card) => change((s) => ({ ...s, added: [...s.added, { id: 'u_' + Date.now().toString(36), status: 'todo', ...card }] }))} onEdit={(id, patch) => change((s) => ({ ...s, edits: { ...s.edits, [id]: { ...s.edits?.[id], ...patch } } }))} onDelete={(c) => askConfirm(`「${c.title}」 카드를 업무현황에서 삭제합니다.`, '삭제', () => removeCard(c.id))} />}
          {tab === 'funds' && <Funds mobile={mobile} />}
        </div>
      </main>

      <style>{`@keyframes hyUp{from{opacity:0;transform:translateY(16px) scale(.97)}}
@keyframes hyPop{0%{opacity:0;transform:scale(.88)}60%{opacity:1;transform:scale(1.035)}100%{transform:none}}
.hy-in{animation:hyUp .42s cubic-bezier(.2,.8,.2,1) backwards}
.hy-pop{animation:hyPop .32s cubic-bezier(.2,.9,.3,1.1) backwards}
.hy-work button{transition:transform .12s cubic-bezier(.2,.8,.2,1),background .15s,color .15s}
.hy-work button:active{transform:scale(.93)}`}</style>
      <style>{'@keyframes hyBlink{0%,100%{box-shadow:0 0 0 0 rgba(140,29,64,0)}50%{box-shadow:0 0 0 7px rgba(140,29,64,.5)}}'}</style>
      {needsOpen && (
        <div onClick={() => setNeedsOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 95, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div className="hy-pop" onClick={(e) => e.stopPropagation()} style={{ ...cardBox, width: 780, maxWidth: '100%', maxHeight: '86%', display: 'flex', flexDirection: 'column', padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 }}>
              <span style={{ alignSelf: 'center', display: 'flex' }}><Hiro size={28} /></span>
              <span style={{ fontSize: 17, fontWeight: 700 }}>히로가 요청한 자료</span>
              <span style={{ fontSize: 12.5, color: 'var(--text-2)', flex: 1 }}>판단에 필요한데 아직 없는 것들이야. 주면 체크해 줘.</span>
              <button style={{ ...btn(), padding: '4px 10px' }} onClick={() => navigator.clipboard?.writeText(needs.filter((n) => !st.needDone?.[n.id]).map((n, i) => `${i + 1}\t${n.name}\t${n.why}\t${n.ref || ''}`).join('\n'))}>
                표 복사
              </button>
              <button style={{ ...btn(), padding: '4px 10px' }} onClick={() => setNeedsOpen(false)}>
                ✕
              </button>
            </div>
            <div style={{ overflow: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, lineHeight: 1.45 }}>
                <thead>
                  <tr>
                    {['No', '필요한 자료', '왜 필요한지', '관련 업무', '요청일', '받음'].map((h) => (
                      <th key={h} style={{ textAlign: 'left', padding: '7px 9px', background: 'var(--surface2)', border: '1px solid var(--line)', font: `600 11px ${MONO}`, color: 'var(--text-2)', whiteSpace: 'nowrap' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {needs.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: 16, border: '1px solid var(--line)', color: 'var(--text-2)' }}>
                        지금 요청한 자료는 없어.
                      </td>
                    </tr>
                  )}
                  {needs.map((n, i) => {
                    const done = !!st.needDone?.[n.id]
                    const td = { padding: '7px 9px', border: '1px solid var(--line)', verticalAlign: 'top', opacity: done ? 0.45 : 1, textDecoration: done ? 'line-through' : 'none' }
                    return (
                      <tr key={n.id}>
                        <td style={{ ...td, font: `500 11px ${MONO}`, width: 28 }}>{i + 1}</td>
                        <td style={{ ...td, fontWeight: 600 }}>{n.name}</td>
                        <td style={td}>{n.why}</td>
                        <td style={{ ...td, color: 'var(--text-2)' }}>{n.ref}</td>
                        <td style={{ ...td, font: `500 11px ${MONO}`, whiteSpace: 'nowrap' }}>{n.date?.slice(5)}</td>
                        <td style={{ ...td, textAlign: 'center', opacity: 1, width: 40 }}>
                          <input type="checkbox" checked={done} onChange={(e) => change((s) => ({ ...s, needDone: { ...s.needDone, [n.id]: e.target.checked } }))} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {undo && (
        <div className="hy-pop" style={{ position: 'fixed', left: '50%', bottom: 28, transform: 'translateX(-50%)', zIndex: 80, display: 'flex', gap: 14, alignItems: 'center', maxWidth: 'min(640px, 86%)', padding: '11px 12px 11px 18px', borderRadius: 14, background: 'var(--text)', color: 'var(--bg)', boxShadow: '0 12px 30px rgba(0,0,0,.3)', fontSize: 13.5 }}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{undo.text}</span>
          <button
            style={{ border: 0, borderRadius: 9, padding: '6px 13px', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, cursor: 'pointer', background: 'var(--bg)', color: 'var(--text)' }}
            onClick={() => {
              change(undo.prev)
              setUndo(null)
            }}
          >
            되돌리기
          </button>
        </div>
      )}
      {confirms.length > 0 && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div className="hy-pop" style={{ ...cardBox, width: 380, maxWidth: '100%', padding: 22 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>확인</div>
            <div style={{ fontSize: 14, lineHeight: 1.6, marginTop: 8 }}>{confirms[0].text}</div>
            <div style={{ fontSize: 13, color: RED, marginTop: 6 }}>확인을 누르면 바로 반영됩니다. 진행할까요?</div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>
              <button style={btn()} onClick={() => setConfirms((q) => q.slice(1))}>
                취소
              </button>
              <button
                style={{ ...btn(), background: RED, borderColor: RED, color: '#fff' }}
                onClick={() => {
                  confirms[0].run()
                  setConfirms((q) => q.slice(1))
                }}
              >
                {confirms[0].yes}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 대화 · 알림 패널 — macOS 알림 센터처럼 오른쪽에서 밀려 나와 화면 위에 덮인다. 바깥을 누르면 닫힌다 */}
      {chatOpen && <div onClick={() => setChatOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 59 }} />}
      <aside
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          zIndex: 60,
          width: mobile ? '100%' : 410,
          paddingTop: 'env(safe-area-inset-top)',
          background: 'color-mix(in srgb, var(--bg2) 80%, transparent)',
          backdropFilter: 'blur(30px)',
          WebkitBackdropFilter: 'blur(30px)',
          borderLeft: '1px solid var(--line)',
          boxShadow: chatOpen ? '-18px 0 50px rgba(0,0,0,.18)' : 'none',
          transform: chatOpen ? 'none' : 'translateX(105%)',
          transition: 'transform .28s cubic-bezier(.2,.8,.2,1)',
        }}
      >
        {chat}
      </aside>
    </div>
  )
}
