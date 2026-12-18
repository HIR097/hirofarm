import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocalStorage } from '../hooks/useLocalStorage.js'
import * as sync from '../lib/sync.js'

// 살 것 탭 — 성과급 보상 몫에서 살 것을 한도 안에서 정한다.
//   한도·처음 후보: secure/wishlist.js (암호화)
//   화면에서 바꾼 것(상태·가격·추가·삭제·한 줄 평): hy_wish → sync 'wishlist'
// 상태: cand 후보 → wait 72시간 대기(30만 이상만) → ok 확정 → done 구매완료
// 한도 합계에는 확정 + 구매완료만 들어간다. 구매완료는 실결제가로 센다.

const SYNC_KEY = 'wishlist'
const RED = '#e5484d'
const GREEN = '#22c55e'
const HOUR = 3600000
const EMPTY = { items: [], seeded: [] }

const pad = (n) => String(n).padStart(2, '0')
const won = (n) => `${(n || 0).toLocaleString('ko-KR')}원`
const newer = (a, b) => !b || Date.parse(a) > Date.parse(b)
const clock = (iso) => {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const md = (iso) => {
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
const toNum = (s) => Number(String(s).replace(/[^\d]/g, '')) || 0
const spent = (it) => (it.status === 'done' ? it.paid ?? it.price : it.price) || 0

const card = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 14, padding: 18, marginBottom: 14, minWidth: 0 }
const h2 = { fontSize: 15, fontWeight: 700, letterSpacing: '-.01em' }
const dim = { fontSize: 12, color: 'var(--text-3)' }
const input = {
  font: "500 13px 'Pretendard Variable'", color: 'var(--text)', background: 'var(--bg)',
  border: '1px solid var(--line)', borderRadius: 9, padding: '7px 10px', minWidth: 0, outline: 'none',
}
const btn = (kind) => ({
  font: "600 12px 'Pretendard Variable'", borderRadius: 9, padding: '6px 11px', cursor: 'pointer', whiteSpace: 'nowrap',
  border: kind === 'main' ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: kind === 'main' ? 'var(--accent)' : 'transparent',
  color: kind === 'main' ? 'var(--accent-text)' : kind === 'bad' ? RED : 'var(--text-2)',
})

function Row({ it, cfg, now, onPatch, onMove, onRemove, onDone }) {
  const [paying, setPaying] = useState(false)
  const [paid, setPaid] = useState('')
  const [priceText, setPriceText] = useState(null) // 가격 칸을 고치는 동안만 값이 있다
  const [review, setReview] = useState(it.review || '')
  useEffect(() => setReview(it.review || ''), [it.review])

  const needsWait = it.price >= cfg.waitOver
  const locked = it.lockUntil && now < Date.parse(it.lockUntil)
  const waitEnd = it.waitFrom ? Date.parse(it.waitFrom) + cfg.waitHours * HOUR : 0
  const waitLeft = Math.max(0, Math.ceil((waitEnd - now) / HOUR))
  const monthOld = it.status === 'done' && it.doneAt && now - Date.parse(it.doneAt) > 30 * 24 * HOUR

  return (
    <div style={{ padding: '12px 0', borderTop: '1px solid var(--line)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, textDecoration: it.status === 'done' ? 'line-through' : 'none', color: it.status === 'done' ? 'var(--text-2)' : 'var(--text)' }}>
            {it.name}
            <span style={{ marginLeft: 8, font: "600 10.5px 'Pretendard Variable'", color: 'var(--text-3)', border: '1px solid var(--line)', borderRadius: 6, padding: '1px 6px', textDecoration: 'none', display: 'inline-block' }}>
              {it.cat}
            </span>
          </div>
          {it.src && <div style={{ ...dim, marginTop: 2 }}>{it.src}</div>}
        </div>

        {/* 가격 — 구매완료 전까지는 바로 고칠 수 있다 */}
        {it.status === 'done' ? (
          <div style={{ fontSize: 14, fontWeight: 700, textAlign: 'right' }}>
            {won(spent(it))}
            {it.paid != null && it.paid !== it.price && <div style={dim}>정가 {won(it.price)}</div>}
          </div>
        ) : (
          <input
            inputMode="numeric"
            placeholder="가격 미정"
            value={priceText ?? (it.price ? it.price.toLocaleString('ko-KR') : '')}
            onChange={(e) => setPriceText(e.target.value)}
            onBlur={() => {
              if (priceText != null && toNum(priceText) !== it.price) onPatch({ price: toNum(priceText) })
              setPriceText(null)
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
            style={{ ...input, width: 110, textAlign: 'right', fontWeight: 700 }}
          />
        )}

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {it.status === 'cand' && (
            locked ? (
              <span style={{ ...dim, alignSelf: 'center' }}>밤에 넣은 것 · {md(it.lockUntil)} 06시부터</span>
            ) : !it.price ? (
              <span style={{ ...dim, alignSelf: 'center' }}>가격을 먼저 넣기</span>
            ) : needsWait ? (
              <button style={btn()} onClick={() => onPatch({ status: 'wait', waitFrom: new Date().toISOString() })}>72시간 대기 시작</button>
            ) : (
              <button style={btn('main')} onClick={() => onMove('ok')}>확정</button>
            )
          )}
          {it.status === 'wait' && (
            waitLeft > 0 ? (
              <span style={{ ...dim, alignSelf: 'center' }}>남은 {waitLeft}시간 · {md(new Date(waitEnd).toISOString())} {clock(new Date(waitEnd).toISOString())}</span>
            ) : (
              <button style={btn('main')} onClick={() => onMove('ok')}>아직도 사고 싶다 · 확정</button>
            )
          )}
          {it.status === 'ok' && !paying && (
            <button style={btn('main')} onClick={() => { setPaid(String(it.price)); setPaying(true) }}>구매완료</button>
          )}
          {it.status === 'ok' && paying && (
            <>
              <input autoFocus inputMode="numeric" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="실결제가" style={{ ...input, width: 100, textAlign: 'right' }} />
              <button style={btn('main')} onClick={() => { onDone(toNum(paid)); setPaying(false) }}>저장</button>
              <button style={btn()} onClick={() => setPaying(false)}>취소</button>
            </>
          )}
          {(it.status === 'wait' || it.status === 'ok') && !paying && (
            <button style={btn()} onClick={() => onPatch({ status: 'cand', waitFrom: null })}>후보로</button>
          )}
          {it.status === 'done' && (
            <button style={btn()} onClick={() => onPatch({ status: 'ok', paid: null, doneAt: null })}>되돌리기</button>
          )}
          {it.status === 'cand' && <button style={btn('bad')} onClick={onRemove}>삭제</button>}
        </div>
      </div>

      {it.status === 'done' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
          <span style={{ ...dim, color: monthOld && !it.review ? RED : 'var(--text-3)', fontWeight: monthOld && !it.review ? 600 : 400 }}>
            {md(it.doneAt)} 구매{monthOld && !it.review ? ' · 한 달 지남' : ''}
          </span>
          <input
            value={review}
            onChange={(e) => setReview(e.target.value)}
            onBlur={() => review !== (it.review || '') && onPatch({ review })}
            placeholder="한 줄 평 — 한 달 써 보니 어땠나"
            style={{ ...input, flex: '1 1 220px' }}
          />
        </div>
      )}
    </div>
  )
}

function Section({ title, hint, sum, children }) {
  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <div style={h2}>{title}</div>
        {hint && <div style={dim}>{hint}</div>}
        {sum != null && <div style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700 }}>{sum}</div>}
      </div>
      {children}
    </div>
  )
}

export default function Wishlist() {
  const cfg = (typeof window !== 'undefined' && window.__HY_DATA__?.wishlist) || null
  const [raw, setRaw] = useLocalStorage('hy_wish', JSON.stringify(EMPTY))
  const [stamp, setStamp] = useLocalStorage('hy_wish_stamp', '')
  const [syncMsg, setSyncMsg] = useState('')
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState({ name: '', price: '', cat: '' })
  const [showAllowance, setShowAllowance] = useState(false)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(t)
  }, [])

  const stored = useMemo(() => {
    try {
      const v = JSON.parse(raw)
      return { items: v.items || [], seeded: v.seeded || [] }
    } catch {
      return EMPTY
    }
  }, [raw])

  // 아직 깔리지 않은 seed 를 후보로 붙여서 본다. 무엇이든 한 번 고치면 그때 함께 저장된다.
  const items = useMemo(() => {
    const fresh = (cfg?.seed || []).filter((s) => !stored.seeded.includes(s.id)).map((s) => ({ ...s, status: 'cand' }))
    return [...stored.items, ...fresh]
  }, [stored, cfg])
  const save = (next) => setRaw(JSON.stringify({ items: next, seeded: [...new Set([...stored.seeded, ...(cfg?.seed || []).map((s) => s.id)])] }))

  // ── 기기 간 동기화 (12주 플랜 탭과 같은 방식) ──
  const skipPush = useRef(true)
  const stampRef = useRef(stamp)
  stampRef.current = stamp
  useEffect(() => {
    const pull = async () => {
      if (!sync.isConfigured() || !sync.isLoggedIn()) return
      try {
        const remote = await sync.pull(SYNC_KEY)
        if (remote && newer(remote.updatedAt, stampRef.current)) {
          skipPush.current = true
          if (remote.value?.items) setRaw(JSON.stringify(remote.value))
          setStamp(remote.updatedAt)
          setSyncMsg(`${clock(remote.updatedAt)} 불러옴`)
        }
      } catch (e) {
        setSyncMsg(e.message || '불러오기 실패')
      }
    }
    pull()
    const onVis = () => { if (document.visibilityState === 'visible') pull() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (skipPush.current) {
      skipPush.current = false
      return
    }
    if (!sync.isConfigured() || !sync.isLoggedIn()) return
    const t = setTimeout(async () => {
      try {
        const at = new Date().toISOString()
        await sync.push(SYNC_KEY, JSON.parse(raw), at)
        setStamp(at)
        setSyncMsg(`${clock(at)} 저장됨`)
      } catch (e) {
        setSyncMsg(e.message || '저장 실패')
      }
    }, 1500)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw])

  if (!cfg) {
    return <div style={{ color: 'var(--text-3)', padding: 20 }}>살 것 데이터가 없습니다 (secure/wishlist.js 잠금 해제 필요)</div>
  }

  const by = (s) => items.filter((it) => it.status === s)
  const total = items.filter((it) => it.status === 'ok' || it.status === 'done').reduce((a, it) => a + spent(it), 0)
  const left = cfg.cap - total
  const over = left < 0
  const candSum = by('cand').reduce((a, it) => a + (it.price || 0), 0)
  const dday = Math.ceil((new Date(`${cfg.payday}T00:00:00`) - now) / (24 * HOUR))

  const patch = (id, p) => { setMsg(''); save(items.map((it) => (it.id === id ? { ...it, ...p } : it))) }
  const move = (it, status) => {
    // 확정은 한도 안에서만. 넘으면 확정된 것 중 하나를 먼저 내려야 한다.
    if (status === 'ok' && total + it.price > cfg.cap) {
      setMsg(`「${it.name}」을 확정하면 한도를 ${won(total + it.price - cfg.cap)} 넘습니다. 확정된 것 중 하나를 먼저 후보로 내리세요.`)
      return
    }
    patch(it.id, { status })
  }
  const add = () => {
    const name = form.name.trim()
    if (!name) return
    const d = new Date()
    const [from, to] = cfg.night
    const night = d.getHours() >= from || d.getHours() < to
    let lockUntil = null
    if (night) {
      const u = new Date(d)
      if (d.getHours() >= from) u.setDate(u.getDate() + 1)
      u.setHours(to, 0, 0, 0)
      lockUntil = u.toISOString()
    }
    save([...items, { id: `u-${d.getTime()}`, name, price: toNum(form.price), cat: form.cat || cfg.cats[0], status: 'cand', addedAt: d.toISOString(), lockUntil }])
    setForm({ name: '', price: '', cat: form.cat })
    setMsg(night ? '밤에 넣은 것은 후보로만 들어갑니다. 내일 06시 이후에 다시 보고 정하세요.' : '')
  }

  const rows = (list) =>
    list.map((it) => (
      <Row
        key={it.id}
        it={it}
        cfg={cfg}
        now={now}
        onPatch={(p) => patch(it.id, p)}
        onMove={(s) => move(it, s)}
        onDone={(paid) => patch(it.id, { status: 'done', paid, doneAt: new Date().toISOString() })}
        onRemove={() => { setMsg(''); save(items.filter((x) => x.id !== it.id)) }}
      />
    ))
  const empty = (text) => <div style={{ ...dim, padding: '10px 0 2px', borderTop: '1px solid var(--line)' }}>{text}</div>

  return (
    <div style={{ width: '100%', minWidth: 0, marginTop: 8 }}>
      {/* 한도 게이지 */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ font: "600 11px 'Pretendard Variable'", letterSpacing: '.08em', color: 'var(--text-3)' }}>
            {cfg.title} · {dday > 0 ? `D-${dday}` : dday === 0 ? '오늘 입금' : '입금 지남'}
          </div>
          {syncMsg && <div style={{ ...dim, marginLeft: 'auto' }}>{syncMsg}</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '8px 0 10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 30, fontWeight: 700, letterSpacing: '-.02em', color: over ? RED : 'var(--text)' }}>{won(total)}</span>
          <span style={{ fontSize: 15, color: 'var(--text-3)' }}>/ {won(cfg.cap)}</span>
          <span style={{ marginLeft: 'auto', fontSize: 14, fontWeight: 700, color: over ? RED : GREEN }}>
            {over ? `${won(-left)} 초과` : `${won(left)} 남음`}
          </span>
        </div>
        <div style={{ height: 10, borderRadius: 6, background: 'var(--bg)', border: '1px solid var(--line)', overflow: 'hidden' }}>
          <div style={{ width: `${Math.min(100, (total / cfg.cap) * 100)}%`, height: '100%', background: over ? RED : 'var(--accent)', transition: 'width .3s' }} />
        </div>
        <div style={{ ...dim, marginTop: 10, lineHeight: 1.7 }}>
          확정 + 구매완료만 셉니다. 보상 몫 {won(cfg.reward)} 중 {won(cfg.cap)}이 이 목록이고, 나머지 {won(cfg.reward - cfg.cap)}은 용도 미정입니다.
          <br />
          {won(cfg.waitOver)} 이상은 {cfg.waitHours}시간 대기를 거쳐야 확정할 수 있고, {cfg.night[0]}시~{pad(cfg.night[1])}시에 넣은 것은 다음 날 아침까지 후보에 묶입니다.
        </div>
        {msg && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: RED }}>{msg}</div>}
      </div>

      {/* 추가 */}
      <div style={{ ...card, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="살 것" style={{ ...input, flex: '2 1 180px' }} />
        <input inputMode="numeric" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="가격 (모르면 비움)" style={{ ...input, flex: '1 1 110px', textAlign: 'right' }} />
        <select value={form.cat || cfg.cats[0]} onChange={(e) => setForm({ ...form, cat: e.target.value })} style={{ ...input, flex: '0 0 auto' }}>
          {cfg.cats.map((c) => <option key={c}>{c}</option>)}
        </select>
        <button style={btn('main')} onClick={add}>후보에 추가</button>
      </div>

      <Section title="확정" hint="입금되면 살 것" sum={won(by('ok').reduce((a, it) => a + it.price, 0))}>
        {by('ok').length ? rows(by('ok')) : empty('아직 확정한 것이 없습니다.')}
      </Section>

      {by('wait').length > 0 && (
        <Section title={`${cfg.waitHours}시간 대기`} hint="시간이 지난 뒤에도 사고 싶으면 확정">
          {rows(by('wait'))}
        </Section>
      )}

      <Section title="후보" hint={`${by('cand').length}개 · 가격 있는 것 합계`} sum={won(candSum)}>
        {by('cand').length ? rows(by('cand')) : empty('후보가 없습니다.')}
      </Section>

      {by('done').length > 0 && (
        <Section title="구매완료" hint="실결제가 기준" sum={won(by('done').reduce((a, it) => a + spent(it), 0))}>
          {rows(by('done'))}
        </Section>
      )}

      {cfg.allowance?.length > 0 && (
        <div style={card}>
          <button onClick={() => setShowAllowance(!showAllowance)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'baseline', width: '100%', color: 'var(--text)', flexWrap: 'wrap' }}>
            <span style={h2}>월 용돈으로 이미 사는 것</span>
            <span style={dim}>한도에 넣지 않음 · 겹쳐 사지 않게 확인용</span>
            <span style={{ ...dim, marginLeft: 'auto' }}>{showAllowance ? '접기' : `${cfg.allowance.length}개 펼치기`}</span>
          </button>
          {showAllowance && (
            <div style={{ marginTop: 10 }}>
              {cfg.allowance.map((a, i) => (
                <div key={i} style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: '1px solid var(--line)', fontSize: 13 }}>
                  <span style={{ flex: '0 0 92px', color: 'var(--text-3)' }}>{a.month}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>{a.name}</span>
                  <span style={{ fontWeight: 600 }}>{won(a.price)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
