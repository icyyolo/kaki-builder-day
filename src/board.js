import { createClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import './board.css'

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
)

const $ = (id) => document.getElementById(id)
const seen = new Map() // ask id -> "status|tags|text" signature
let firstLoad = true

function setStatus(msg) {
  $('status').textContent = msg
}

function setCounter(id, value) {
  const el = $(id)
  const next = String(value ?? 0)
  if (el.textContent !== next) {
    el.textContent = next
    const box = el.parentElement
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

async function loadAsks() {
  const { data, error } = await supabase
    .from('asks')
    .select('id, text, table_no, tags, status')
    .order('created_at', { ascending: false })
    .limit(6)
  if (error) return setStatus('asks: ' + error.message)
  const list = $('asks')
  list.replaceChildren()
  for (const a of data) {
    const sig = `${a.status}|${(a.tags || []).join(',')}|${a.text}`
    const li = document.createElement('li')
    li.className = a.status
    if (!firstLoad && seen.get(a.id) !== sig) li.classList.add('flash')
    seen.set(a.id, sig)

    const dot = document.createElement('span')
    dot.className = 'dot ' + a.status
    const text = document.createElement('span')
    text.className = 'text'
    text.textContent = a.text
    const table = document.createElement('span')
    table.className = 'table'
    table.textContent = a.table_no ? `Table ${a.table_no}` : ''
    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.textContent = (a.tags && a.tags[0]) || 'General'
    li.append(dot, text, table, tag)
    list.append(li)
  }
  firstLoad = false
  $('asks-empty').classList.toggle('show', data.length === 0)
}

async function loadLeaders() {
  const { data, error } = await supabase
    .from('leaderboard')
    .select('helper_name, helps')
    .order('helps', { ascending: false })
    .limit(5)
  if (error) return setStatus('leaderboard: ' + error.message)
  const list = $('leaders')
  list.replaceChildren()
  data.forEach((r, i) => {
    const li = document.createElement('li')
    const rank = document.createElement('span')
    rank.className = 'rank'
    rank.textContent = i + 1
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = r.helper_name
    const helps = document.createElement('span')
    helps.className = 'helps'
    helps.textContent = '+' + r.helps
    li.append(rank, name, helps)
    list.append(li)
  })
  $('leaders-empty').classList.toggle('show', data.length === 0)
}

function renderQR() {
  const url = location.origin + '/'
  QRCode.toCanvas($('qr'), url, { width: 152, margin: 0, color: { dark: '#16181D', light: '#FFFFFF' } })
  $('join-url').textContent = location.host
}

let pending
function refreshSoon(fn) {
  clearTimeout(pending)
  pending = setTimeout(fn, 150)
}

async function refreshAll() {
  await Promise.all([loadAsks(), loadLeaders(), loadCounters()])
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
    .subscribe((state) => setStatus(state === 'SUBSCRIBED' ? 'live' : state.toLowerCase()))

  // Safety net in case a Realtime event is missed.
  setInterval(refreshAll, 30000)
}

start()
