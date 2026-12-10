import { createClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import './board.css'

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
)

const $ = (id) => document.getElementById(id)
const seen = new Map() // ask id -> "status|tags|text" signature
const solvedAt = new Map() // ask id -> ms when we first saw it solved
const SOLVED_SHOW_MS = 30000
const FADE_MS = 4000
let asks = []
let firstLoad = true

function setStatus(msg) {
  $('status').textContent = msg
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function setCounter(id, value) {
  const node = $(id)
  const next = String(value ?? 0)
  if (node.textContent !== next) {
    node.textContent = next
    const box = node.parentElement
    box.classList.remove('bump')
    void box.offsetWidth
    box.classList.add('bump')
  }
}

async function loadCounters() {
  const count = (q) => q.then((r) => r.count ?? 0)
  const [solved, open, builders] = await Promise.all([
    count(supabase.from('asks').select('id', { count: 'exact', head: true }).eq('status', 'solved')),
    count(supabase.from('asks').select('id', { count: 'exact', head: true }).neq('status', 'solved')),
    count(supabase.from('profiles').select('id', { count: 'exact', head: true })),
  ])
  setCounter('c-solved', solved)
  setCounter('c-open', open)
  setCounter('c-builders', builders)
}

// ---------- Live asks: solved ones stay ~30 s, fade, then leave ----------
async function loadAsks() {
  const { data, error } = await supabase
    .from('asks')
    .select('id, text, table_no, tags, status, updated_at')
    .order('created_at', { ascending: false })
    .limit(14)
  if (error) return setStatus('asks: ' + error.message)
  const now = Date.now()
  for (const a of data) {
    if (a.status !== 'solved') solvedAt.delete(a.id)
    else if (!solvedAt.has(a.id)) solvedAt.set(a.id, firstLoad ? Date.parse(a.updated_at) || 0 : now)
  }
  asks = data
  renderAsks()
  firstLoad = false
}

function renderAsks() {
  const now = Date.now()
  const visible = asks
    .filter((a) => a.status !== 'solved' || now - solvedAt.get(a.id) < SOLVED_SHOW_MS)
    .slice(0, 6)
  const list = $('asks')
  list.replaceChildren(
    ...visible.map((a) => {
      const sig = `${a.status}|${(a.tags || []).join(',')}|${a.text}`
      const li = el('li', a.status)
      if (!firstLoad && seen.has(a.id) && seen.get(a.id) !== sig) li.classList.add('flash')
      if (!firstLoad && !seen.has(a.id)) li.classList.add('enter')
      seen.set(a.id, sig)
      if (a.status === 'solved') {
        // Negative delay keeps the fade continuous across re-renders.
        const age = now - solvedAt.get(a.id)
        li.style.setProperty('--fade-delay', `${SOLVED_SHOW_MS - FADE_MS - age}ms`)
        li.classList.add('fading')
      }
      li.append(
        el('span', 'dot ' + a.status),
        el('span', 'text', a.text),
        el('span', 'table', a.table_no ? `Table ${a.table_no}` : ''),
        el('span', 'tag', a.status === 'solved' ? 'Solved' : (a.tags && a.tags[0]) || 'General'),
      )
      return li
    }),
  )
  $('asks-empty').classList.toggle('show', visible.length === 0)
}

async function loadLeaders() {
  const { data, error } = await supabase
    .from('leaderboard')
    .select('helper_name, helps')
    .order('helps', { ascending: false })
    .limit(5)
  if (error) return setStatus('leaderboard: ' + error.message)
  $('leaders').replaceChildren(
    ...data.map((r, i) => {
      const li = el('li')
      li.append(el('span', 'rank', i + 1), el('span', 'name', r.helper_name), el('span', 'helps', '+' + r.helps))
      return li
    }),
  )
  $('leaders-empty').classList.toggle('show', data.length === 0)
}

// ---------- Mashups banner + ticker ----------
let pitches = []
let pitchIdx = 0
function showPitch() {
  const box = $('mashup')
  if (!pitches.length) return
  const p = pitches[pitchIdx % pitches.length]
  const wrap = el('div', 'mash-card')
  wrap.append(el('div', 'mash-name', p.name), el('div', 'mash-pitch', p.pitch), el('div', 'mash-who', `${p.a_name} × ${p.b_name}`))
  const old = box.querySelector('.mash-card')
  if (old) {
    old.classList.add('out')
    setTimeout(() => old.remove(), 500)
  } else box.replaceChildren()
  box.append(wrap)
}

function renderTicker() {
  const items = pitches.map((p) => `${p.name} — ${p.a_name} × ${p.b_name}`)
  const track = $('ticker-track')
  if (!items.length) return track.replaceChildren(el('span', null, 'Scan someone’s QR in the Twins tab. Get a startup.'))
  // Two copies so the CSS loop is seamless.
  const run = () => items.map((t) => el('span', null, t))
  track.replaceChildren(...run(), ...run())
  track.style.setProperty('--ticker-s', `${Math.max(20, items.length * 7)}s`)
}

async function loadMashups() {
  const [{ data: ps }, { data: cs }] = await Promise.all([
    supabase.from('pitches').select('id, a_name, b_name, name, pitch').order('created_at', { ascending: false }).limit(8),
    supabase.from('connections').select('name, met, points').limit(3),
  ])
  if (ps) {
    const changed = ps.map((p) => p.id).join() !== pitches.map((p) => p.id).join()
    pitches = ps
    if (changed) {
      pitchIdx = 0
      showPitch()
      renderTicker()
    }
  }
  if (cs) {
    $('connected').replaceChildren(
      ...cs.map((c) => {
        const li = el('li')
        li.append(el('span', null, c.name), el('b', null, `${c.points ?? c.met} pts`))
        return li
      }),
    )
  }
}

// ---------- MATCH! takeover: one new pitch at a time, ~6 s each ----------
const queue = []
let playing = false
async function enqueueMatch(p) {
  const { data: h } = await supabase.from('handshakes').select('bonus').eq('a', p.a).eq('b', p.b).maybeSingle()
  queue.push({ ...p, bonus: h?.bonus ?? 1 })
  if (!playing) playNext()
}

function playNext() {
  const p = queue.shift()
  const box = $('takeover')
  if (!p) {
    playing = false
    box.classList.remove('show')
    return
  }
  playing = true
  const label = p.bonus >= 5 ? 'OPPOSITES ATTRACT! +5' : p.bonus >= 3 ? 'TWINS MATCHED! +3' : 'MATCH! +1'
  $('tk-label').textContent = label
  $('tk-who').textContent = `${p.a_name} × ${p.b_name}`
  $('tk-name').textContent = p.name
  $('tk-pitch').textContent = p.pitch
  box.classList.remove('show')
  void box.offsetWidth
  box.classList.add('show')
  setTimeout(playNext, 6000)
}

function renderQR() {
  const url = location.origin + '/'
  QRCode.toCanvas($('qr'), url, { width: 168, margin: 0, color: { dark: '#16181D', light: '#FFFFFF' } })
  $('join-url').textContent = location.host
}

let pending
function refreshSoon(fn) {
  clearTimeout(pending)
  pending = setTimeout(fn, 150)
}

async function refreshAll() {
  await Promise.all([loadAsks(), loadLeaders(), loadCounters(), loadMashups()])
}

async function start() {
  renderQR()
  const { data: s } = await supabase.auth.getSession()
  if (!s.session) {
    const { error } = await supabase.auth.signInAnonymously()
    if (error) return setStatus('sign-in failed: ' + error.message)
  }
  await refreshAll()

  supabase
    .channel('board')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'asks' }, () => refreshSoon(refreshAll))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => refreshSoon(refreshAll))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pitches' }, ({ new: p }) => {
      enqueueMatch(p)
      refreshSoon(refreshAll)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'handshakes' }, () => refreshSoon(refreshAll))
    .subscribe((state) => setStatus(state === 'SUBSCRIBED' ? '● live' : state.toLowerCase()))

  // Safety net in case a Realtime event is missed.
  setInterval(refreshAll, 30000)
  // Let solved asks age out without waiting for a fetch.
  setInterval(renderAsks, 5000)
  // Rotate mashups banner.
  setInterval(() => {
    if (pitches.length > 1) {
      pitchIdx++
      showPitch()
    }
  }, 8000)
}

start()
