// Kaki networking mode: "Find your project twin".
// Twins tab (pgvector match_twins + overlap fallback), My QR handshake, mashup pitches.
// main.js hooks: import { mountTwins }, a "Twins" tab button, and mountTwins(app, state, toast) at the end of renderFeed().
import QRCode from 'qrcode';
import { supabase } from './supabase.js';
import './twins.css';

const t = {
  app: null,
  state: null,
  toast: () => {},
  started: false,
  loading: false,
  loaded: false,
  embedSig: null,
  profiles: [],
  twins: [],
  met: [],
  pitches: [],
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STOP = new Set('the and for with that this from into your our app tool using build building based made make platform about thing'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const me = () => t.state?.user?.id;
const short = (s, n = 60) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

export function mountTwins(app, state, toast) {
  if (!state?.user || !state.profile) return;
  t.app = app;
  t.state = state;
  t.toast = toast || t.toast;
  start();
  maybeEmbed();
  paint();
}

// ---------- One-time setup: handshake from ?meet=, Realtime ----------
function start() {
  if (t.started) return;
  t.started = true;
  handleMeetParam();
  supabase
    .channel('twins')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'handshakes' }, ({ new: h }) => {
      if (h.a !== me() && h.b !== me()) return;
      const other = h.a === me() ? h.b : h.a;
      const p = t.profiles.find((x) => x.id === other);
      if (p) t.toast(`You met ${p.name}. +${isTwin(other) ? 3 : 1}`);
      load();
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pitches' }, ({ new: p }) => {
      if (p.a !== me() && p.b !== me()) return;
      t.toast(`Mashup: ${p.name}. ${p.pitch}`);
      load();
    })
    .subscribe();
}

async function handleMeetParam() {
  const params = new URLSearchParams(location.search);
  const other = params.get('meet');
  if (!other) return;
  params.delete('meet');
  history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : '') + location.hash);
  if (!UUID.test(other)) return t.toast('That QR code is not a kaki code.');
  if (other === me()) return t.toast('That is your own QR. Show it to someone else.');
  const [a, b] = [me(), other].sort();
  const { error } = await supabase.from('handshakes').insert({ a, b });
  if (error && error.code !== '23505') return t.toast('Handshake failed: ' + error.message);
  t.state.tab = 'twins';
  t.app.querySelector('[data-tab="twins"]')?.click();
  await load();
  const p = t.profiles.find((x) => x.id === other);
  t.toast(error ? `You already met ${p?.name || 'them'}.` : `Handshake with ${p?.name || 'a builder'}! +${isTwin(other) ? 3 : 1}`);
  const { data } = await supabase.functions.invoke('twin-pitch', { body: { other } });
  if (data?.pitch) load();
}

// Re-embed after join or profile save (signature of what feeds the embedding changed).
async function maybeEmbed() {
  const p = t.state.profile;
  const sig = `${p.building}|${(p.skills || []).join(',')}`;
  if (sig === t.embedSig) return;
  t.embedSig = sig;
  const { data } = await supabase.functions.invoke('embed-profile', { body: {} });
  if (data?.ok) load();
}

// ---------- Data ----------
function isTwin(id) {
  return t.twins.some((x) => x.id === id);
}

function overlapTwins() {
  const mine = t.profiles.find((x) => x.id === me()) || t.state.profile;
  const myTokens = new Set([...(mine.skills || []).map((s) => 's:' + s), ...[...words(mine.building)].map((w) => 'w:' + w)]);
  return t.profiles
    .filter((p) => p.id !== me())
    .map((p) => {
      const theirs = new Set([...(p.skills || []).map((s) => 's:' + s), ...[...words(p.building)].map((w) => 'w:' + w)]);
      const shared = [...theirs].filter((x) => myTokens.has(x)).length;
      const sim = myTokens.size && theirs.size ? shared / Math.sqrt(myTokens.size * theirs.size) : 0;
      return { ...p, similarity: sim };
    })
    .sort((x, y) => y.similarity - x.similarity);
}

async function load() {
  if (t.loading) return;
  t.loading = true;
  try {
    const id = me();
    const [profiles, twins, met, pitches] = await Promise.all([
      supabase.from('profiles').select('id, name, table_no, building, skills'),
      supabase.rpc('match_twins', { me: id, k: 3 }),
      supabase.from('handshakes').select('a, b, created_at').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
      supabase.from('pitches').select('*').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
    ]);
    t.profiles = profiles.data || [];
    const ai = (twins.data || []).map((x) => ({ ...x, ai: true }));
    const fill = overlapTwins().filter((x) => !ai.some((y) => y.id === x.id));
    t.twins = [...ai, ...fill].slice(0, 3);
    t.met = met.data || [];
    t.pitches = pitches.data || [];
    t.loaded = true;
  } finally {
    t.loading = false;
  }
  paint();
}

// ---------- View ----------
function whyAndOpener(p) {
  const mine = t.state.profile;
  const skills = (p.skills || []).filter((s) => (mine.skills || []).includes(s));
  const mw = words(mine.building);
  const shared = [...words(p.building)].filter((w) => mw.has(w));
  let why = 'Different stacks, so fresh eyes on each other’s demo.';
  if (skills.length && shared.length) why = `Both into ${skills.slice(0, 2).join(' + ')}, and both building around “${shared[0]}”.`;
  else if (skills.length) why = `You both know ${skills.slice(0, 2).join(' + ')}.`;
  else if (shared.length) why = `You are both building around “${shared[0]}”.`;
  const topic = skills[0] || (p.skills || [])[0] || 'the demo';
  const opener = `“How are you handling ${topic} in ${short(p.building || 'your project', 40)}?”`;
  return { why, opener };
}

function twinCard(p) {
  const pct = Math.round(Math.max(0, Math.min(1, p.similarity || 0)) * 100);
  const { why, opener } = whyAndOpener(p);
  const metAlready = t.met.some((h) => h.a === p.id || h.b === p.id);
  return `<div class="card twin">
    <div class="meta"><span>Table ${esc(p.table_no)} · ${esc(p.name)}${metAlready ? ' · met' : ''}</span><span class="status open">${pct}% similar</span></div>
    <div class="ask-text">${esc(short(p.building || 'Building something secret', 90))}</div>
    <div class="twin-why">${esc(why)}</div>
    <div class="twin-opener">Opener: ${esc(opener)}</div>
  </div>`;
}

function metList() {
  const rows = t.met.map((h) => {
    const other = h.a === me() ? h.b : h.a;
    const p = t.profiles.find((x) => x.id === other);
    const pitch = t.pitches.find((x) => x.a === h.a && x.b === h.b);
    return `<li><span>${esc(p?.name || 'A builder')}${p?.table_no ? ` · T${esc(p.table_no)}` : ''}</span><b>+${isTwin(other) ? 3 : 1}</b>${
      pitch ? `<div class="twin-pitch"><b>${esc(pitch.name)}</b> ${esc(pitch.pitch)}</div>` : ''
    }</li>`;
  });
  return rows.length ? `<ul class="met-list">${rows.join('')}</ul>` : '<div class="hint">Nobody yet. Scan a twin’s QR with your phone camera.</div>';
}

function paint() {
  const { app, state } = t;
  if (!app || state.view !== 'feed' || state.tab !== 'twins') return;
  const list = app.querySelector('#list');
  if (!list) return;
  app.querySelector('#stuck')?.setAttribute('hidden', '');
  if (!t.loaded) load();
  const points = t.met.reduce((n, h) => n + (isTwin(h.a === me() ? h.b : h.a) ? 3 : 1), 0);
  list.innerHTML = `
    <h3 class="twin-h">Your project twins</h3>
    ${t.loaded ? (t.twins.length ? t.twins.map(twinCard).join('') : '<div class="empty">No other builders yet.</div>') : '<div class="empty">Finding your twins…</div>'}
    <div class="card my-qr">
      <canvas id="myQr"></canvas>
      <div>
        <h3 class="twin-h">My QR</h3>
        <div class="hint">A twin scans this with their phone camera. You both score: +1, or +3 for a top-3 twin.</div>
      </div>
    </div>
    <div class="card">
      <div class="meta"><span class="met-count">Met: <b>${t.met.length}</b> builders</span><span class="status solved">${points} pts</span></div>
      ${metList()}
    </div>`;
  QRCode.toCanvas(list.querySelector('#myQr'), `${location.origin}/?meet=${me()}`, { width: 132, margin: 1 });
}
