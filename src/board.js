import { createClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import './board.css'

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  {
    auth: {
      storageKey: 'kaki-board-auth',
      persistSession: true,
      autoRefreshToken: true,
    },
  },
)

const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g
const URL_OR_SPAM_RE = /\b(?:https?|ftp):\/\/\S+|\bwww\.\S+|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:t\.me|wa\.me|bit\.ly|tinyurl\.com|goo\.gl|ow\.ly|is\.gd|discord\.gg|discord\.com|linktr\.ee)\b(?:\/\S*)?|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/gi
const PROFANITY_RE = /\b(?:f[u*]ck(?:er|ers|ing|ed|s)?|motherf[u*]ck(?:er|ers|ing)?|sh[i1!]t(?:ty|ting|ted|head|s)?|bullsh[i1!]t|dipsh[i1!]t|b[i1!]tch(?:es|ing|y)?|a[s$]{2}hole(?:s)?|jackass(?:es)?|dumbass(?:es)?|bastard(?:s)?|cunt(?:s)?|dick(?:head|s)?|cock(?:sucker|s)?|pussy|pussies|whore(?:s)?|slut(?:s)?|wanker(?:s)?|twat(?:s)?|bollocks|fag(?:got|gots|s)?|nigg(?:er|ers|a|as)|retard(?:ed|s)?|chink(?:s)?|spic(?:s)?|kike(?:s)?|tranny|trannies|lanjiao|kanina|knnb|knn|ccb|cb|pukimak|cheebye)\b/gi

function moderateText(value, { maxLen = 200, fallback = '' } = {}) {
  let s = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return fallback
  s = s
    .replace(URL_OR_SPAM_RE, '[link]')
    .replace(/(.)\1{4,}/gu, '$1$1$1')
    .replace(PROFANITY_RE, (m) => '*'.repeat(m.length))
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return fallback
  if (maxLen && s.length > maxLen) {
    s = s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…'
  }
  return s
}

function moderateName(value, fallback = 'Builder') {
  return moderateText(value, { maxLen: 48, fallback })
}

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
      const text = moderateText(a.text, { maxLen: 180, fallback: '(redacted)' })
      const tableNo = moderateText(a.table_no, { maxLen: 16 })
      const tagLabel = a.status === 'solved' ? 'Solved' : moderateText((a.tags && a.tags[0]) || 'General', { maxLen: 24, fallback: 'General' })
      li.append(
        el('span', 'dot ' + a.status),
        el('span', 'text', text),
        el('span', 'table', tableNo ? `Table ${tableNo}` : ''),
        el('span', 'tag', tagLabel),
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
      li.append(el('span', 'rank', i + 1), el('span', 'name', moderateName(r.helper_name, 'A kaki')), el('span', 'helps', '+' + r.helps))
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
  wrap.append(
    el('div', 'mash-name', moderateText(p.name, { maxLen: 50, fallback: 'Mystery.ai' })),
    el('div', 'mash-pitch', moderateText(p.pitch, { maxLen: 200, fallback: 'Two builders teamed up.' })),
    el('div', 'mash-who', `${moderateName(p.a_name)} × ${moderateName(p.b_name)}`),
  )
  const old = box.querySelector('.mash-card')
  if (old) {
    old.classList.add('out')
    setTimeout(() => old.remove(), 500)
  } else box.replaceChildren()
  box.append(wrap)
}

function renderTicker() {
  const items = pitches.map(
    (p) => `${moderateText(p.name, { maxLen: 50, fallback: 'Mystery.ai' })} — ${moderateName(p.a_name)} × ${moderateName(p.b_name)}`,
  )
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
        li.append(el('span', null, moderateName(c.name)), el('b', null, `${c.points ?? c.met} pts`))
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
  $('tk-who').textContent = `${moderateName(p.a_name)} × ${moderateName(p.b_name)}`
  $('tk-name').textContent = moderateText(p.name, { maxLen: 50, fallback: 'Mystery.ai' })
  $('tk-pitch').textContent = moderateText(p.pitch, { maxLen: 200, fallback: 'Two builders teamed up.' })
  box.classList.remove('show')
  void box.offsetWidth
  box.classList.add('show')
  setTimeout(playNext, 6000)
}

function renderQR() {
  const url = location.origin + '/'
  QRCode.toCanvas($('qr'), url, { width: 160, margin: 0, color: { dark: '#16181D', light: '#FFFFFF' } })
  $('join-url').textContent = location.host
}

// ---------- Room constellation: 2D embedding map + glowing handshake lines ----------
const SVG_NS = 'http://www.w3.org/2000/svg'
const CONST_W = 500
const CONST_H = 365
const PULSE_MS = 6000
let constellationNodes = []
let constellationEdges = []
const freshHandshakes = new Map() // "a|b" -> expiresAt ms

function svgEl(tag, attrs, text) {
  const node = document.createElementNS(SVG_NS, tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  }
  if (text != null) node.textContent = text
  return node
}

function edgeKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

function bonusClass(bonus) {
  if (bonus >= 5) return 'bonus-5'
  if (bonus >= 3) return 'bonus-3'
  return 'bonus-1'
}

function pulseHandshake(h) {
  if (!h?.a || !h?.b) return
  const key = edgeKey(h.a, h.b)
  freshHandshakes.set(key, Date.now() + PULSE_MS)
  if (!constellationEdges.some((e) => edgeKey(e.a, e.b) === key)) {
    constellationEdges.push({ a: h.a, b: h.b, bonus: h.bonus ?? 1, created_at: h.created_at })
  }
  renderConstellation()
  setTimeout(() => {
    if ((freshHandshakes.get(key) || 0) <= Date.now()) {
      freshHandshakes.delete(key)
      renderConstellation()
    }
  }, PULSE_MS + 60)
}

function renderConstellation() {
  const svg = $('constellation')
  const now = Date.now()
  for (const [k, exp] of freshHandshakes) {
    if (exp <= now) freshHandshakes.delete(k)
  }

  $('constellation-empty').classList.toggle('show', constellationNodes.length === 0)
  if (!constellationNodes.length) {
    svg.replaceChildren()
    return
  }

  const byId = new Map()
  for (const n of constellationNodes) {
    byId.set(n.id, {
      id: n.id,
      name: moderateName(n.name, 'Builder'),
      px: Math.max(24, Math.min(CONST_W - 24, (Number(n.x) || 0.5) * CONST_W)),
      py: Math.max(24, Math.min(CONST_H - 24, (Number(n.y) || 0.5) * CONST_H)),
    })
  }

  const defs = svgEl('defs')
  const filter = svgEl('filter', { id: 'const-glow', x: '-30%', y: '-30%', width: '160%', height: '160%' })
  filter.append(svgEl('feGaussianBlur', { stdDeviation: '3.2', result: 'blur' }))
  const merge = svgEl('feMerge')
  merge.append(svgEl('feMergeNode', { in: 'blur' }), svgEl('feMergeNode', { in: 'SourceGraphic' }))
  filter.append(merge)
  defs.append(filter)

  const bg = svgEl('g')
  for (const r of [65, 130, 195]) {
    bg.append(svgEl('circle', { class: 'const-ring', cx: CONST_W / 2, cy: CONST_H / 2, r }))
  }
  bg.append(
    svgEl('line', { class: 'const-axis', x1: 0, y1: CONST_H / 2, x2: CONST_W, y2: CONST_H / 2 }),
    svgEl('line', { class: 'const-axis', x1: CONST_W / 2, y1: 0, x2: CONST_W / 2, y2: CONST_H }),
  )

  const edges = svgEl('g')
  const pulseEdges = svgEl('g')
  const connectedIds = new Set()
  const pulsingIds = new Set()

  for (const e of constellationEdges) {
    const pa = byId.get(e.a)
    const pb = byId.get(e.b)
    if (!pa || !pb) continue
    connectedIds.add(e.a)
    connectedIds.add(e.b)
    const bCls = bonusClass(e.bonus ?? 1)
    const coords = { x1: pa.px, y1: pa.py, x2: pb.px, y2: pb.py }
    if (freshHandshakes.has(edgeKey(e.a, e.b))) {
      pulsingIds.add(e.a)
      pulsingIds.add(e.b)
      pulseEdges.append(
        svgEl('line', { ...coords, class: `const-edge-pulse ${bCls}`, filter: 'url(#const-glow)' }),
        svgEl('line', { ...coords, class: 'const-edge-beam' }),
      )
    } else {
      edges.append(svgEl('line', { ...coords, class: `const-edge ${bCls}` }))
    }
  }

  const nodes = svgEl('g')
  const labels = svgEl('g')
  for (const p of byId.values()) {
    const isConn = connectedIds.has(p.id)
    const isPulse = pulsingIds.has(p.id)
    const haloCls = isPulse ? 'const-halo pulse' : isConn ? 'const-halo' : 'const-halo idle'
    const nodeCls = isPulse ? 'const-node pulse' : isConn ? 'const-node connected' : 'const-node'
    nodes.append(
      svgEl('circle', { class: haloCls, cx: p.px, cy: p.py, r: isPulse ? 12 : isConn ? 9 : 7 }),
      svgEl('circle', { class: nodeCls, cx: p.px, cy: p.py, r: isPulse ? 5.5 : isConn ? 4.6 : 3.6 }),
    )
    const shortName = p.name.length > 12 ? `${p.name.slice(0, 11)}…` : p.name
    const anchor = p.px < 70 ? 'start' : p.px > CONST_W - 70 ? 'end' : 'middle'
    const dx = anchor === 'start' ? 7 : anchor === 'end' ? -7 : 0
    const dy = p.py < 42 ? 17 : -10
    labels.append(
      svgEl(
        'text',
        {
          class: isConn ? 'const-label connected' : 'const-label',
          x: p.px + dx,
          y: p.py + dy,
          'text-anchor': anchor,
        },
        shortName,
      ),
    )
  }

  svg.replaceChildren(defs, bg, edges, pulseEdges, nodes, labels)
}

async function loadConstellation() {
  const [{ data: nodes, error: nErr }, { data: edges, error: eErr }] = await Promise.all([
    supabase.rpc('room_constellation'),
    supabase.from('handshakes').select('a, b, bonus, created_at'),
  ])
  if (nErr) return setStatus('constellation: ' + nErr.message)
  if (eErr) return setStatus('handshakes: ' + eErr.message)
  constellationNodes = nodes || []
  constellationEdges = edges || []
  renderConstellation()
}

let pending
function refreshSoon(fn) {
  clearTimeout(pending)
  pending = setTimeout(fn, 150)
}

async function refreshAll() {
  await Promise.all([loadAsks(), loadLeaders(), loadCounters(), loadMashups(), loadConstellation()])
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
    .on('postgres_changes', { event: '*', schema: 'public', table: 'handshakes' }, (payload) => {
      if (payload.eventType === 'INSERT') pulseHandshake(payload.new)
      refreshSoon(refreshAll)
    })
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
